# Authentication

The Canadian Dental Care Plan (CDCP) application uses the RAOIDC service for
authentication, which implements the OpenID Connect authentication standard.

OpenID Connect (OIDC) is an extension of OAuth 2.0, a standard for delegating
authorization to access resources. OIDC enables clients to authenticate users
with an identity provider and obtain their basic profile information in a
standardized way. OIDC uses RESTful APIs and JSON data formats for
interoperability.

The RAOIDC service is owned by the Government of Canada's Enterprise Cyber
Authentication System (ECAS) team.

CDCP uses the _authorization code flow with proof key for code exchange (PKCE)_
OAuth flow to authenticate users. All OIDC security parameters (`state`,
`nonce`, `code_verifier`, and client assertion `jti`) are generated with Node's
cryptographically secure `node:crypto` `randomInt` helper
([`crypto-utils.ts`](../../app/.server/utils/crypto-utils.ts)).

To sign in to a local frontend with the real nonprod RAOIDC service, see
[Testing RAOIDC locally through the cluster Squid proxy](./raoidc-local-testing-with-squid-proxy.md).

## Authentication routes

The CDCP frontend provides the following routes/endpoints
([`app/routes/auth/$.tsx`](../../app/routes/auth/$.tsx)) to handle the
authentication process:

- `/auth/login{?returnto=...}`: redirects to `/auth/login/raoidc` preserving the query string
- `/auth/login/{provider-id}`: initiates the login process
- `/auth/callback/{provider-id}`: handles the response from the RAOIDC service
- `/auth/logout{?locale=(en|fr)}`: destroys the application session (and its session-scoped storage) and initiates RAOIDC/RASCL logout

## Login Process

The login process consists of three main steps:

1. CDCP initiates the login process via a GET request to
   `/auth/login/{provider-id}` (rejecting unsafe `returnto` values with `400`).
   It persists a per-state OIDC handshake transaction (`codeVerifier`, `nonce`,
   `returnUrl`, and the SHA-256 hash of a random browser-binding token) in
   `AuthHandshakeStore` (Redis with a TTL configured via
   `AUTH_HANDSHAKE_TTL_SECONDS`, default `900`, or a development-only bounded
   in-memory fallback via `AuthHandshakeConfig`). `AuthHandshakeCookieService`
   (configured by `AuthCookieConfig` and `AuthHandshakeConfig`) sets a
   per-state `HttpOnly` browser-binding cookie (`__Host-cdcp_auth_tx_<tag>`
   with `Path=/; Secure` and no `Domain` in production when
   `SESSION_COOKIE_SECURE=true`, or `cdcp_auth_tx_<tag>` scoped to `Path=/auth`
   otherwise), pruning excess abandoned-tab cookies beyond
   `AUTH_HANDSHAKE_MAX_COOKIES` (default `5`), and redirects the user to
   RAOIDC's authorization endpoint with `Cache-Control: no-store` and the
   following parameters:
   - `response_type=code`: indicates that CDCP expects an _authorization code_ as the response
   - `client_id`: the unique identifier of CDCP registered with RAOIDC (`AUTH_RAOIDC_CLIENT_ID`)
   - `redirect_uri`: the CDCP callback URL (`/auth/callback/{provider-id}`)
   - `scope`: `openid profile`
   - `state`: a cryptographically random string used to prevent CSRF attacks
   - `nonce`: a cryptographically random string bound to the handshake and verified in the returned ID token
   - `code_challenge`: a SHA-256 base64url-encoded hash of `code_verifier`
   - `code_challenge_method`: `S256`

2. RAOIDC authenticates the user and (optionally) obtains their consent for the
   requested scope. If successful, RAOIDC redirects the user back to the
   `redirect_uri` with the following parameters:
   - `code`: the single-use authorization code that can be exchanged for tokens
   - `state`: the same value that was sent in the authorization request

3. In `/auth/callback/{provider-id}`, CDCP validates that a single well-formed
   `state` parameter and its matching per-state browser-binding cookie are
   present, then atomically verifies the binding hash and consumes the
   per-state transaction in `AuthHandshakeStore` before exchanging the
   authorization code. If the handshake is missing, expired, replayed, or
   mismatched (clearing any stale/mismatched per-state binding cookie with
   `Max-Age=0`):
   - an already-authenticated session with an unexpired ID token is redirected
     to `/` without exchanging the code or modifying the session;
   - an unauthenticated request or a session with an expired ID token fails
     closed with HTTP `400` and `Cache-Control: no-store` (preventing redirect
     loops, including when cookies are blocked).

   Once a valid handshake is consumed, CDCP sends a POST request to RAOIDC's
   token endpoint using a `PS256`-signed JWT client assertion:
   - `grant_type=authorization_code`: indicates that CDCP is using the authorization code grant type
   - `client_id`: the same value that was sent in the first request
   - `client_assertion_type`: `urn:ietf:params:oauth:client-assertion-type:jwt-bearer`
   - `client_assertion`: short-lived JWT signed with CDCP's private RSA key (`AUTH_JWT_PRIVATE_KEY`)
   - `code`: the authorization code received in the previous step
   - `redirect_uri`: the same value that was sent in the first request
   - `code_verifier`: the original random string used to derive `code_challenge`

   During the token exchange, RAOIDC verifies `code_verifier` and the client
   assertion, and returns:
   - `access_token`: an opaque/encrypted token used only to call RAOIDC's userinfo endpoint (not stored in the CDCP session)
   - `id_token`: a JWE-encrypted signed JWT containing the user's identity claims (`sub`, `sid`, `nonce`, `iss`, `aud`, etc.), encrypted with CDCP's public RSA key
   - `token_type`: the type of the token, usually `Bearer`
   - `expires_in`: the number of seconds until the access token expires

   CDCP decrypts the `id_token` using CDCP's private RSA key, verifies its
   signature against RAOIDC's JWKS as well as its `iss` (matching discovery
   `serverMetadata.issuer`), `aud` (matching `AUTH_RAOIDC_CLIENT_ID`), and
   `nonce` (matching the consumed handshake `nonce`), and then calls RAOIDC's
   userinfo endpoint with the `access_token`. The returned `userinfo_token` is
   likewise decrypted and verified against RAOIDC's JWKS, `iss`, and `aud`.

4. **Session rotation and storage continuity:** Once token and userinfo
   verification succeed, `/auth/callback/{provider-id}` rotates the Express
   session, explicitly saves it before redirecting, and clears the per-state
   binding cookie before redirecting to the handshake `returnUrl`:
   - When the same user `(iss, sub)` re-authenticates (including a concurrent
     second tab completing login), CDCP calls
     `session.regenerate({ preserveOriginalId: true })`, rotating the session ID
     while extending sliding session-scoped storage and recording `originalId`
     on the rotated session so active multi-step flows continue seamlessly.
   - On first login or when a different user (`sub`) or issuer (`iss`) signs in,
     CDCP calls `session.regenerate({ preserveOriginalId: false })`, rotating
     the session ID to prevent session fixation and deleting prior
     session-scoped storage. See [Session storage](./session-storage.md).

## JWE Decryption

RAOIDC encrypts tokens using JSON Web Encryption (JWE), which is a standard for
securing the content of JWTs. JWEs consist of five parts, separated by dots:

- `header`: a base64url-encoded JSON object that contains information about the
  encryption algorithm and the key
- `encrypted_key`: a base64url-encoded encrypted version of the symmetric key
  used to encrypt the payload
- `iv`: a base64url-encoded initialization vector used for the encryption
- `ciphertext`: a base64url-encoded encrypted version of the payload, which is
  the JWT
- `tag`: a base64url-encoded authentication tag that verifies the integrity of
  the ciphertext

CDCP uses the `jose` library (`compactDecrypt` and `jwtVerify`) to handle JWE
decryption and JWT signature/claim verification.
