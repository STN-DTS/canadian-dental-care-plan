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
OAuth flow to authenticate users.

To sign in to a local frontend with the real nonprod RAOIDC service, see
[Testing RAOIDC locally through the cluster Squid proxy](./raoidc-local-testing-with-squid-proxy.md).

## Authentication provider

`AUTH_PROVIDER` selects the sign-in provider. The `/auth/*` routes use it
through the shared `AuthService` contract in
[`auth-service.ts`](../../app/.server/auth/auth-service.ts).
Protected routes use the provider-neutral `AuthSessionValidator` contract; the
current implementation validates RAOIDC sessions, while iSAMS session support
remains follow-up work.

| Value              | Sign-in                                                                                                                          |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `raoidc` (default) | The RAOIDC service at `AUTH_RAOIDC_BASE_URL`. Environments that also set `raoidc` in `ENABLED_MOCKS` point it at the local mock. |
| `oidc`             | iSAMS OpenID Connect **connectivity proof only**. It never signs a CDCP user in; see below.                                      |

`AUTH_LOGOUT_REDIRECT_URL`, `AUTH_RAOIDC_BASE_URL`, `AUTH_RAOIDC_CLIENT_ID`, and
`AUTH_RAOIDC_METADATA_CACHE_TTL_SECONDS` are validated only for `raoidc`.
`AUTH_JWT_PRIVATE_KEY` is required by both providers, each with its own key
validation. Each provider's `/auth/login/<provider>` and
`/auth/callback/<provider>` routes return 404 unless that provider is selected,
so there is no fallback between providers.

### iSAMS OIDC connectivity and encrypted UserInfo proof

`AUTH_PROVIDER=oidc` proves that the frontend can complete an iSAMS
authorization code exchange and decrypt the encrypted `/oauth2/userinfo` JWE
response. It is not a complete iSAMS sign-in: CDCP sessions, refresh and logout
are follow-up work.

- `/auth/login/oidc` discovers the issuer's endpoints, stores a fresh state,
  nonce and PKCE verifier in the server-side session, and redirects with an S256
  challenge, the configured scopes (`AUTH_OIDC_SCOPE`), and the registered
  redirect URI.
- Discovery runs live on login and callback by default. To reuse discovery
  between requests in the same process, set a positive
  `AUTH_OIDC_DISCOVERY_CACHE_TTL_SECONDS`. The cache holds the provider
  configuration, not user tokens or claims.
- `/auth/callback/oidc` checks the state, exchanges the code with the original
  verifier and an RS256 `private_key_jwt` client assertion (signed with
  `AUTH_JWT_PRIVATE_KEY` / `-sig`), validates the ID token's signature, issuer,
  audience, expiry and nonce, and calls the discovered `userinfo_endpoint` with
  the Bearer access token.
- The `/oauth2/userinfo` response must be `application/jwt` encrypted as a JWE
  (`RSA-OAEP` / `RSA-OAEP-256` with `A256GCM` / `A128CBC-HS256`) and is
  decrypted with the separate `AUTH_OIDC_ENCRYPTION_PRIVATE_KEY` (`-enc`).
  Nested signed JWTs (`cty: "JWT"`) are verified against the discovered JWKS.
  The decrypted `sub` must match the ID token's `sub`, and self-asserted
  `profile` claims are parsed separately from ILoA2-proofed `verified_claims`
  (`ca_gc_tf` / `ILoA2`), whose absence is handled gracefully.
- For an authorized iSAMS Test check, add `account-mapper:read` to
  `AUTH_OIDC_SCOPE`. After validating UserInfo, the callback uses the same
  Bearer access token to call `GET /api/v1/sp/userinfo` (or the configured
  `INTEROP_ACCOUNT_MAPPER_USERINFO_PATHNAME`) under
  `INTEROP_ACCOUNT_MAPPER_BASE_URI`, sending `Ocp-Apim-Subscription-Key` when
  `INTEROP_ACCOUNT_MAPPER_SUBSCRIPTION_KEY` is configured. It refuses redirects
  and does not retry.
  The response is `application/json` matching the DEV OpenAPI `UserInfoResponse`
  shape: `applicationGuid` (a nonblank opaque string of up to 256 characters
  with no whitespace), `sin` (a nine-digit string with a valid checksum), and
  optional/nullable `uid`. The repository exposes `AccountMapperUserInfoResponseEntity`
  and the service maps it via `AccountMapperDtoMapper` to
  `AccountMapperUserInfoResponseDto` (`applicationGuid`, redacted `sin`, and
  `uid: Option<string>`). The SIN stays redacted across both layers.
  The server-side callback result includes `account: Option<AccountMapperUserInfoResponseDto>`,
  holding `applicationGuid`, redacted `sin`, and `uid` when AccountMapper was requested,
  or `Option.none()` otherwise. An HTTP or validation failure fails the check.
  Neither value is logged, sent to the browser, saved in the session, or used
  to make an identity decision yet.
  For local development, set `INTEROP_ACCOUNT_MAPPER_PROVIDER=mock` to use
  the in-process repository, which returns a synthetic identity without making
  an AccountMapper request or requiring `INTEROP_ACCOUNT_MAPPER_BASE_URI`.
  This setting applies only to `AUTH_PROVIDER=oidc`; do not add `account-mapper`
  to `ENABLED_MOCKS`.
- It clears the temporary values and returns only
  `{ outcome: 'connectivity-verified', authenticated: false, issuer, userInfoVerified, hasVerifiedClaims, verifiedAt }`.
  Tokens and claims are discarded, so protected routes stay inaccessible.
- Failures return the error code and correlation ID only. Logs record a bounded
  reason, never tokens, codes, verifiers, keys, claims or provider text.

| Setting                                    | Description                                                                                      |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| `AUTH_OIDC_ISSUER_URL`                     | HTTPS issuer identifier; endpoints come from its discovery document.                             |
| `AUTH_OIDC_DISCOVERY_CACHE_TTL_SECONDS`    | Lifetime of cached discovery configuration, from 0 to 600 seconds. Default: 0 (uncached).        |
| `AUTH_OIDC_CLIENT_ID`                      | Client ID from the iSAMS registration.                                                           |
| `AUTH_OIDC_REDIRECT_URI`                   | Exact registered redirect URI ending in `/auth/callback/oidc`; HTTPS except loopback.            |
| `AUTH_JWT_PRIVATE_KEY`                     | RSA (2048-bit or larger) signing key (`-sig`) registered for `private_key_jwt`; from secrets.    |
| `AUTH_OIDC_PRIVATE_KEY_ID`                 | `kid` of the registered signing key (`-sig`).                                                    |
| `AUTH_OIDC_ENCRYPTION_PRIVATE_KEY`         | Separate RSA (2048-bit or larger) encryption key (`-enc`) for `/oauth2/userinfo` JWE decryption. |
| `AUTH_OIDC_SCOPE`                          | Space-delimited OAuth scopes including `openid` (default: `openid profile email`).               |
| `AUTH_OIDC_CLIENT_ASSERTION_AUDIENCE`      | `token-endpoint` (default) or `issuer`; confirm against the registration.                        |
| `INTEROP_ACCOUNT_MAPPER_PROVIDER`          | AccountMapper repository: `default` (calls AccountMapper) or `mock` (synthetic identity).        |
| `INTEROP_ACCOUNT_MAPPER_BASE_URI`          | HTTPS base URI for AccountMapper (required when `INTEROP_ACCOUNT_MAPPER_PROVIDER=default`).      |
| `INTEROP_ACCOUNT_MAPPER_USERINFO_PATHNAME` | Pathname appended to `INTEROP_ACCOUNT_MAPPER_BASE_URI` (default: `/api/v1/sp/userinfo`).         |
| `INTEROP_ACCOUNT_MAPPER_SUBSCRIPTION_KEY`  | Optional APIM subscription key (`Ocp-Apim-Subscription-Key`) sent when configured.               |

## Authentication routes

The CDCP frontend provides the following routes/endpoints to handle the
authentication process:

- `/auth/login/{provider-id}`: initiates the login process
- `/auth/callback/{provider-id}`: handles the response from the RAOIDC service
- `/auth/logout{?locale=(en|fr)}`: initiates the logout process

## Login Process

The login process consists of three main steps:

1. CDCP initiates the login process by sending a GET request to
   `/auth/login/{provider-id}`, which redirects the user to the authorization
   endpoint RAOIDC. The authorization request includes the following parameters:
   - `response_type=code`: indicates that CDCP expects an _authorization code_ as the response
   - `client_id`: the unique identifier of CDCP registered with RAOIDC
   - `redirect_uri`: the CDCP URL where the user will be redirected after authorization
   - `scope`: the requested permissions, such as `openid`, `profile`, or `email`
   - `state`: a random string used to prevent CSRF attacks
   - `code_challenge`: a hashed and base64url-encoded version of a randomly generated string,
     called the `code_verifier`, which will be used later to verify the authorization code
   - `code_challenge_method`: the method used to generate the code challenge, such as `S256` for SHA-256

1. RAOIDC authenticates the user and (optionally) obtains their consent for the
   requested scope. If successful, RAOIDC redirects the user back to the
   `redirect_uri` with the following parameters:
   - `code`: the authorization code that can be exchanged for an access token and an ID token
   - `state`: the same value that was sent in the previous request, this is used to ensure
     that the response being handled is for the same authentication request

1. In `/auth/callback/{provider-id}`, CDCP verifies that the `state` parameter
   matches the one stored in the session, and sends a POST request to RAOIDC's
   token endpoint to exchange the authorization code for a token response. The
   token exchange request includes the following parameters:
   - `grant_type=authorization_code`: indicates that CDCP is using the authorization code grant type
   - `client_id`: the same value that was sent in the first request
   - `code`: the authorization code received in the previous step
   - `redirect_uri`: the same value that was sent in the first request
   - `code_verifier`: the original random string that was used to generate the code challenge in the first request

   During the token exchange, RAOIDC verifies that the `code_verifier` matches
   the `code_challenge` that was sent in the first request, and returns a token
   response that contains the following:
   - `access_token`: a JSON Web Token (JWT) that can be used to access protected
     resources, such as the userinfo endpoint. The access token is encrypted by
     RAOIDC and **cannot** be decrypted by CDCP.
   - `id_token`: a JWT that contains information about the user's identity, such
     as their name, email, or sub (subject) identifier. The ID token is encrypted
     by RAOIDC using CDCP's public RSA keys, and **can** be decrypted by CDCP.
   - `token_type`: the type of the token, usually `Bearer`
   - `expires_in`: the number of seconds until the access token expires

   The `/auth/callback/{provider-id}` endpoint decrypts the ID token using
   CDCP's private RSA key, and stores it in the session along with the encrypted
   access token. It also calls RAOIDC's userinfo endpoint with the access token
   as the authorization header, and receives a JSON object that contains
   additional information about the user, such as their date of birth or social
   insurance number.

   After fetching the user info, the `/auth/callback/{provider-id}` route
   redirects the user to the home page of CDCP.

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

CDCP uses the Jose library to handle JWE decryption.
