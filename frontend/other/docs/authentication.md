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

## Authentication provider

`AUTH_PROVIDER` selects the sign-in provider. The `/auth/*` routes use it
through the shared `AuthClient` contract in
[`auth-client.ts`](../../app/.server/auth/auth-client.ts).
Protected routes use the provider-neutral `AuthSessionValidator` contract,
bound to `RaoidcSessionValidator` for `raoidc` and `OidcSessionValidator` for
`isams`.

| Value              | Sign-in                                                                                                                          |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `raoidc` (default) | The RAOIDC service at `AUTH_RAOIDC_BASE_URL`. Environments that also set `raoidc` in `ENABLED_MOCKS` point it at the local mock. |
| `isams`            | iSAMS OpenID Connect sign-in with encrypted UserInfo, AccountMapper SIN resolution, and server-side CDCP sessions.               |

`AUTH_LOGOUT_REDIRECT_URL`, `AUTH_RAOIDC_BASE_URL`, `AUTH_RAOIDC_CLIENT_ID`, and
`AUTH_RAOIDC_METADATA_CACHE_TTL_SECONDS` are validated only for `raoidc`.
`AUTH_JWT_PRIVATE_KEY` is required by both providers, each with its own key
validation; for `isams`, `AUTH_ISAMS_ENCRYPTION_PRIVATE_KEY` must be a distinct
RSA key pair from `AUTH_JWT_PRIVATE_KEY`. Callback routes are gated by
`AUTH_PROVIDER` (`/auth/callback` for `isams`, `/auth/callback/raoidc` for
`raoidc`) and return `404` for the inactive provider, so there is no fallback
between providers.

### iSAMS OIDC sign-in, encrypted UserInfo, AccountMapper, and Back-Channel Logout

`AUTH_PROVIDER=isams` completes an iSAMS authorization code exchange, decrypts
the encrypted `/oauth2/userinfo` JWE response, resolves the user's SIN and
`applicationGuid` from AccountMapper, stores and indexes the authenticated
session server-side with a 3-tier session lifecycle and rotating refresh tokens,
supports RP-initiated logout and OIDC Back-Channel Logout 1.0
(`POST /auth/backchannel-logout`), and redirects back to the validated
`returnto` URL.

- `/auth/login` discovers the issuer's endpoints, stores a fresh state,
  nonce, `max_age` (when sent), and PKCE verifier in the server-side session,
  and redirects with an S256 challenge, the configured scopes
  (`AUTH_ISAMS_SCOPE`), a `claims` JSON parameter requesting user attributes
  exclusively under `userinfo` (never `id_token`), `max_age`
  (`AUTH_ISAMS_MAX_AGE_SECONDS`, default `1200`, omitted when explicitly skipped
  and never `0`), and a callback URI derived from the request origin
  (`<origin>/auth/callback`).
- Discovery runs live on login and callback by default. To reuse discovery
  between requests in the same process, set a positive
  `AUTH_ISAMS_DISCOVERY_CACHE_TTL_SECONDS`. The cache holds the provider
  configuration, not user tokens or claims.
- `/auth/callback` checks the state, exchanges the code with the original
  verifier and an RS256 `private_key_jwt` client assertion (signed with
  `AUTH_JWT_PRIVATE_KEY` / `-sig`), validates the ID token's signature, issuer,
  audience, expiry (using `AUTH_ISAMS_CLOCK_TOLERANCE_SECONDS`, default `30`s),
  nonce, and `auth_time` (when `max_age` was requested), and calls the
  discovered `userinfo_endpoint` with the Bearer access token (using
  `AUTH_ISAMS_REQUEST_TIMEOUT_SECONDS`, default `10`s).
- The `/oauth2/userinfo` response must be `application/jwt` encrypted as a JWE
  (`RSA-OAEP` / `RSA-OAEP-256` with `A256GCM` / `A128CBC-HS256`) and is
  decrypted with the separate `AUTH_ISAMS_ENCRYPTION_PRIVATE_KEY` (`-enc`).
  Nested signed JWTs (`cty: "JWT"`) are verified against the discovered JWKS.
  The decrypted `sub` must match the ID token's `sub`, and self-asserted
  `profile` claims are parsed separately from ILoA2-proofed `verified_claims`
  (`ca_gc_tf` / `ILoA2`), whose absence is handled gracefully.
- After `/auth/callback` verifies the iSAMS callback result, it wraps
  `result.accessToken` in `Redacted` and always invokes
  `AccountMapperService.getUserInfo`
  to call `GET /api/v1/sp/userinfo` (or the configured
  `INTEROP_ACCOUNT_MAPPER_USERINFO_PATHNAME`) under
  `INTEROP_ACCOUNT_MAPPER_BASE_URI`, sending `Ocp-Apim-Subscription-Key` when
  `INTEROP_ACCOUNT_MAPPER_SUBSCRIPTION_KEY` is configured and
  `X-SSO-Correlation-Id` when a valid `sso_correlation_id` was emitted by iSAMS.
  It refuses redirects and does not retry.
  The response is `application/json` matching the DEV OpenAPI `UserInfoResponse`
  shape: `applicationGuid` (a nonblank opaque string of up to 256 characters
  with no whitespace), `sin` (a nine-digit string with a valid checksum), and
  optional/nullable `uid`. The repository exposes `AccountMapperUserInfoResponseEntity`
  and the service maps it via `AccountMapperDtoMapper` to
  `AccountMapperUserInfoResponseDto` (`applicationGuid`, redacted `sin`, and
  `uid: Option<string>`). The SIN stays redacted across both layers.
  An HTTP or validation failure fails the callback before any session is created.
  For local development, set `INTEROP_ACCOUNT_MAPPER_PROVIDER=mock` to use
  the in-process repository, which returns a synthetic identity without making
  an AccountMapper request or requiring `INTEROP_ACCOUNT_MAPPER_BASE_URI`.
  This setting applies only to `AUTH_PROVIDER=isams`; do not add `account-mapper`
  to `ENABLED_MOCKS`.
- On success, `/auth/callback` rotates the session via
  `session.regenerate({ preserveOriginalId })` (preserving session-scoped
  storage only when the same `sub` re-authenticates), stores `idToken` (with
  optional `sid` when emitted by iSAMS), `idTokenRaw`, `idTokenExpiresAt`,
  `authTime` (when present), `userInfoToken` (with AccountMapper's SIN and
  ILoA2-verified `birthdate` when present), `accessToken`,
  `accessTokenExpiresAt`, `refreshToken` (if issued), `applicationGuid`, and
  immutable `authCeilingAt = min(min(login, auth_time) + AUTH_ISAMS_SESSION_MAX_LIFETIME_SECONDS, initial id_token exp)`
  in server-side session storage, persists the
  session (`await session.save()`), registers it in `AuthSessionIndex` (with
  TTL bounded to at least `AUTH_ISAMS_SESSION_MAX_LIFETIME_SECONDS`, rolling
  back via `session.destroy()` if registration fails so unrevocable sessions
  are never issued), emits `auth.session-created` (with
  `cdcp.auth.sso_correlation_id` when present, kept strictly separate from
  per-request `cdcp.correlation_id` and not persisted in session), and redirects
  to `returnUrl`.
  Protected routes validate iSAMS sessions via `OidcSessionValidator` and the
  shared [`auth-session-lifecycle.ts`](../../app/.server/auth/auth-session-lifecycle.ts)
  policy, enforcing all three lifecycle tiers: Tier 1 sliding idle timeout is
  enforced atomically by Express `rolling: true` + `resave: false` via Redis
  `store.touch()` (`EXPIRE`, `SESSION_EXPIRES_SECONDS`) without mutating the
  session blob on GETs (preventing back-channel logout resurrection or rotated
  refresh-token overwrites), while `OidcSessionValidator` enforces Tier 2
  stored `idTokenExpiresAt` and Tier 3 immutable `authCeilingAt` and destroys
  expired or invalid existing iSAMS sessions before redirecting to
  `/auth/login`.
- On `POST /api/session` (`{ action: 'extend' }`) — and **never** on `GET`
  requests — `DefaultAuthSessionRefreshService` (bound only for
  `AUTH_PROVIDER=isams`) enforces the idle timeout and immutable
  `authCeilingAt`, coalesces concurrent same-instance refreshes via an
  in-flight promise map, acquires a per-session `SessionRefreshLock` (Redis
  atomic `SET ... NX PX` + Lua compare-and-delete release, or memory lock, TTL
  derived from `AUTH_ISAMS_REQUEST_TIMEOUT_SECONDS`), reloads the persisted
  session under the lock (`session.reload()`) to avoid double-spending a token
  already rotated by another request or resurrecting a logged-out session, and
  calls `AuthClient.refreshSession()` (`grant_type=refresh_token` with
  `private_key_jwt`, subject match, and strict `auth_time` equality checks —
  logging a warning and keeping the original `auth_time` if omitted). Before
  and after `session.save()`, it checks `AuthSessionIndex.isSessionRevoked()`
  and reloads liveness so a concurrent back-channel logout cannot be
  resurrected. Rotated tokens are persisted while keeping `authCeilingAt`
  immutable (clearing spent `refreshToken` if omitted on rotation and unsetting
  stale `accessTokenExpiresAt` when `expires_in` is omitted), and rotated `sid`
  claims update `AuthSessionIndex` in place via `rotateSessionSid()` without
  dropping the `sub` index. Fatal refresh errors (HTTP `400`/`401` OAuth
  errors, JWT validation failures, `id_token_subject_mismatch`,
  `id_token_auth_time_mismatch`) destroy the session immediately and return
  `401` (`Cache-Control: no-store`). On `RefreshTokenInvalidGrantError`, the
  local session is regenerated empty (without calling `end_session_endpoint`),
  server-only `authOmitMaxAge: true` is saved so the next `/auth/login` omits
  `max_age` once, and `/api/session` returns `401` with `Cache-Control: no-store`
  and `X-Reauth-Required: true`. Transient refresh errors (HTTP `5xx`, network
  or timeout failures, cross-instance lock contention) preserve the local
  session and return `503` (`Cache-Control: no-store`). In `ProtectedLayout`, a
  `401` response from `useApiSession().submit({ action: 'extend' })` navigates
  directly to `/auth/login?returnto=...` and returns `false` so
  `SessionTimeout` does not reset the idle timer.
- On `/auth/logout{?locale=(en|fr)}`, CDCP destroys the local Express session
  (and its session-scoped storage) **first**, automatically unregistering the
  session from `AuthSessionIndex` inside `ExpressSession.destroy()`, audits
  `auth.session-destroyed`, and then builds the provider sign-out URL. For
  `isams`, it discovers the HTTPS `end_session_endpoint`, sends `client_id`,
  `id_token_hint` (from the stored `idTokenRaw` when present), and the
  locale-matched intermediary SLO URI (`AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_EN`
  or `AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_FR`, passed verbatim so query
  serialization encodes it once without double-encoding its embedded landing
  URI). If discovery fails or `end_session_endpoint` is missing/invalid, the
  local session remains destroyed, a warning with a bounded `error.type` is
  logged, and the user is redirected to `AUTH_RASCL_LOGOUT_URL`.
- On `POST /auth/backchannel-logout`, CDCP implements OIDC Back-Channel Logout
  1.0 for server-to-server logout notifications from iSAMS:
  - Express `sessionMiddleware` ignores `/auth/backchannel-logout` so iSAMS
    never mints a browser session, and browser CSRF middleware does not apply.
    Route-level `backchannelLogoutMiddleware` returns `404` when
    `AUTH_PROVIDER !== 'isams'` and `405` (`Allow: POST`) for non-`POST`
    methods. All responses include `Cache-Control: no-store`.
  - Requests must use `Content-Type: application/x-www-form-urlencoded`,
    a body of at most `32 KiB` (enforced via both declared `Content-Length` and
    streaming byte counting), and a single non-empty `logout_token` form field.
  - `AuthClient.verifyBackchannelLogoutToken(logoutToken)` returns an Effect
    `Result` with `Data.TaggedError` failures
    (`BackchannelLogoutUnsupportedError`, `InvalidLogoutTokenError`,
    `LogoutTokenVerificationFailedError`). `RaoidcAuthClient` always returns
    `BackchannelLogoutUnsupportedError`. `IsamsAuthClient` fast-fails malformed
    compact JWS before calling discovery/JWKS, verifies `RS256` against
    iSAMS's discovered `jwks_uri` (cached in `LocalCache` with one
    `ERR_JWKS_NO_MATCHING_KEY` rotation refresh gated by a 30-second cooldown),
    and enforces OIDC Back-Channel Logout 1.0 Section 2.4/2.6: `iss`,
    single-audience `aud`, required `exp`, `iat` freshness (`300s` +
    `AUTH_ISAMS_CLOCK_TOLERANCE_SECONDS`), `jti`,
    `events["http://schemas.openid.net/event/backchannel-logout"]`, optional
    `typ` (`logout+jwt`/`JWT`), no `nonce`, and at least one of `sid` or `sub`.
  - `DefaultAuthSessionIndex` (constructor-injected `AuthSessionIndexBackend`,
    `AuthLogoutTokenStore`, and `AuthSessionTerminator`, bound only for
    `AUTH_PROVIDER=isams`) maintains reverse indexes by `sid` and `sub` in
    Redis 8.0+ per-field expiring hashes (`<prefix>:AUTH_BCL:SID:<sid>`,
    `<prefix>:AUTH_BCL:SUB:<sub>`) or a bounded in-memory LRU (`Temporal.Now`
    expiry), plus a `Store<boolean>` `jti` deduplication namespace
    (`<prefix>:AUTH_BCL:JTI`).
  - Matching by `sid` destroys sessions for that `sid` (requiring `sub` match
    when both are present) while preserving any shared `storageId` still owned
    by a newer live session for the same `sub` after `preserveOriginalId`
    re-authentication; matching by `sub` alone destroys all sessions and
    feature storage for that `sub`. Partial failures keep failed sessions
    indexed and return `400` without recording `jti` so retries complete
    teardown.
  - After teardown succeeds, `jti` is recorded for
    `300 + 2 * AUTH_ISAMS_CLOCK_TOLERANCE_SECONDS` seconds (duplicate `jti`
    retries return idempotent `200` without re-deleting or re-auditing), and
    `AuditService` records `auth.backchannel-logout` with opaque `userId: sub`
    (per destroyed subject, or token `sub`, or `anonymous` for a `sid`-only
    no-op).
  - Nonproduction `isams` deployments exempt both
    `GET=^/\.well-known/jwks\.json$` and `POST=^/auth/backchannel-logout$` from
    `oauth2-proxy` in `gitops/nonprod/overlays/isams/configs/oauth-proxy/config.conf`.
- Failures on interactive auth routes propagate as `AppError`s to the standard
  React Router error handler; back-channel logout returns status-only OIDC
  responses (`200`, `400`, `404`, `405`). Logs record a bounded reason, never
  tokens, codes, verifiers, keys, claims or provider text.

| Setting                                    | Description                                                                                                                                               |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AUTH_ISAMS_ISSUER_URL`                    | HTTPS issuer identifier; endpoints come from its discovery document.                                                                                      |
| `AUTH_ISAMS_DISCOVERY_CACHE_TTL_SECONDS`   | Lifetime of cached discovery configuration, from 0 to 600 seconds. Default: 0 (uncached).                                                                 |
| `AUTH_ISAMS_CLIENT_ID`                     | Client ID from the iSAMS registration.                                                                                                                    |
| `AUTH_JWT_PRIVATE_KEY`                     | RSA (2048-bit or larger) signing key (`-sig`) registered for `private_key_jwt`; from secrets.                                                             |
| `AUTH_ISAMS_ENCRYPTION_PRIVATE_KEY`        | Separate RSA (2048-bit or larger) encryption key (`-enc`) for `/oauth2/userinfo` JWE decryption.                                                          |
| `AUTH_ISAMS_SCOPE`                         | Space-delimited OAuth scopes including `openid` (default: `openid profile email account-mapper:read`).                                                    |
| `AUTH_ISAMS_CLIENT_ASSERTION_AUDIENCE`     | `token-endpoint` (default) or `issuer`; confirm against the registration.                                                                                 |
| `AUTH_ISAMS_MAX_AGE_SECONDS`               | Positive integer `max_age` (seconds) sent on `/oauth2/authorize` for authentication freshness (default: `1200`; never `0`).                               |
| `AUTH_ISAMS_REQUEST_TIMEOUT_SECONDS`       | HTTP request timeout in seconds for iSAMS discovery, token, UserInfo, and JWKS requests (`1`–`60`, default: `10`).                                        |
| `AUTH_ISAMS_CLOCK_TOLERANCE_SECONDS`       | JWT clock skew tolerance in seconds for ID token, nested UserInfo JWT, and back-channel `logout_token` verification (`0`–`120`, default: `30`).           |
| `AUTH_ISAMS_SESSION_MAX_LIFETIME_SECONDS`  | Maximum absolute server-side lifetime in seconds for an iSAMS session (`60`–`86400`, default: `43200` = 12h), further capped by initial `id_token` `exp`. |
| `AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_EN`   | HTTPS `post_logout_redirect_uri` for English RP-initiated logout (default: Canada.ca MSCA EN logout page; override with intermediary SLO URI if needed).  |
| `AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_FR`   | HTTPS `post_logout_redirect_uri` for French RP-initiated logout (default: Canada.ca MSCA FR logout page; override with intermediary SLO URI if needed).   |
| `INTEROP_ACCOUNT_MAPPER_PROVIDER`          | AccountMapper repository: `default` (calls AccountMapper) or `mock` (synthetic identity).                                                                 |
| `INTEROP_ACCOUNT_MAPPER_BASE_URI`          | HTTPS base URI for AccountMapper (required when `INTEROP_ACCOUNT_MAPPER_PROVIDER=default`).                                                               |
| `INTEROP_ACCOUNT_MAPPER_USERINFO_PATHNAME` | Pathname appended to `INTEROP_ACCOUNT_MAPPER_BASE_URI` (default: `/api/v1/sp/userinfo`).                                                                  |
| `INTEROP_ACCOUNT_MAPPER_SUBSCRIPTION_KEY`  | Optional APIM subscription key (`Ocp-Apim-Subscription-Key`) sent when configured.                                                                        |

## Authentication routes

The CDCP frontend provides the following dedicated non-localized routes
([`app/routes/auth/routes.ts`](../../app/routes/auth/routes.ts)) to handle the
authentication process:

- `/auth/login{?returnto=...}` (and legacy `/auth/login/raoidc`): initiates the login process for the configured `AUTH_PROVIDER`
- `/auth/callback`: handles the OAuth 2.0 / OIDC callback when `AUTH_PROVIDER=isams`
- `/auth/callback/raoidc`: handles the OAuth 2.0 / OIDC callback when `AUTH_PROVIDER=raoidc`
- `/auth/logout{?locale=(en|fr)}`: destroys the application session (and its session-scoped storage) and initiates provider logout
- `POST /auth/backchannel-logout`: receives OIDC Back-Channel Logout 1.0 `logout_token` notifications when `AUTH_PROVIDER=isams` (returns `404` for `raoidc`, `405` for non-`POST`, `Cache-Control: no-store`)
- `/.well-known/jwks.json`: publishes the application's public JWKS (`Cache-Control: public, max-age=3600`). For `isams`, it derives strictly public RSA coordinates from `AUTH_JWT_PRIVATE_KEY` (`use: "sig"`, `alg: "RS256"`, RFC 7638 SHA-256 thumbprint `kid`) and `AUTH_ISAMS_ENCRYPTION_PRIVATE_KEY` (`use: "enc"`, `alg: "RSA-OAEP-256"`, RFC 7638 SHA-256 thumbprint `kid`); for `raoidc`, it publishes `AUTH_JWT_PUBLIC_KEY` with its legacy key ID.

## Login Process

The login process consists of four main steps:

1. CDCP initiates the login process via a GET request to `/auth/login` (or
   `/auth/login/raoidc`), rejecting unsafe `returnto` values with `400`. It
   persists a per-state OIDC handshake transaction (`codeVerifier`, `nonce`,
   `returnUrl`, optional `maxAge` for iSAMS, and the SHA-256 hash of a random
   browser-binding token) in `AuthHandshakeStore` (Redis with a TTL configured
   via `AUTH_HANDSHAKE_TTL_SECONDS`, default `900`, or a development-only
   bounded in-memory fallback via `AuthHandshakeConfig`).
   `AuthHandshakeCookieService` (configured by `AuthCookieConfig` and
   `AuthHandshakeConfig`) sets a per-state `HttpOnly` browser-binding cookie
   (`__Host-cdcp_auth_tx_<tag>` with `Path=/; Secure` and no `Domain` in
   production when `SESSION_COOKIE_SECURE=true`, or `cdcp_auth_tx_<tag>` scoped
   to `Path=/auth` otherwise), pruning excess abandoned-tab cookies beyond
   `AUTH_HANDSHAKE_MAX_COOKIES` (default `5`), and redirects the user to the
   provider's authorization endpoint with `Cache-Control: no-store` and:
   - `response_type=code`: indicates that CDCP expects an _authorization code_ as the response
   - `client_id`: the unique identifier of CDCP registered with the provider
   - `redirect_uri`: the CDCP callback URL derived from the active request origin (`/auth/callback` for `isams`, `/auth/callback/raoidc` for `raoidc`)
   - `scope`: the requested OIDC scopes (`openid profile` for RAOIDC; `AUTH_ISAMS_SCOPE` for iSAMS)
   - `state`: a cryptographically random string used to prevent CSRF attacks
   - `nonce`: a cryptographically random string bound to the handshake and verified in the returned ID token
   - `code_challenge`: a SHA-256 base64url-encoded hash of `code_verifier`
   - `code_challenge_method`: `S256`

2. The provider authenticates the user and (optionally) obtains their consent
   for the requested scope. If successful, it redirects the user back to
   `redirect_uri` with:
   - `code`: the single-use authorization code that can be exchanged for tokens
   - `state`: the same value sent in the authorization request

3. In `/auth/callback` (or `/auth/callback/raoidc`), CDCP validates that a
   single well-formed `state` parameter and its matching per-state
   browser-binding cookie are present, then atomically verifies the binding hash
   and consumes the per-state transaction in `AuthHandshakeStore` before
   exchanging the authorization code at the provider's token endpoint using a
   signed JWT client assertion (`PS256` for RAOIDC, `RS256` for iSAMS) and PKCE
   `code_verifier`:
   - If the handshake is missing, expired, replayed, or mismatched (clearing any
     stale/mismatched per-state binding cookie with `Max-Age=0`), no code is
     exchanged: an already-authenticated session with an unexpired ID token is
     redirected to `/` without modifying the session, and an unauthenticated or
     expired session fails closed with HTTP `400` and `Cache-Control: no-store`
     (preventing concurrent multi-tab or cookie-blocked redirect loops).
   - For RAOIDC, the `id_token` is JWE-decrypted and verified against RAOIDC's
     JWKS (including `iss`, `aud`, and `nonce`), and RAOIDC's userinfo endpoint
     is called with `access_token` (the RAOIDC `access_token` is not stored in
     the CDCP session; the returned `userinfo_token` is likewise decrypted and
     verified against RAOIDC's JWKS, `iss`, and `aud`).
   - For iSAMS, the `id_token` is verified (including `iss`, `aud`, `exp`,
     `nonce`, and `auth_time` against `maxAge` when present), the encrypted
     `/oauth2/userinfo` JWE is decrypted (and nested JWS verified when
     `cty: "JWT"`), and `AccountMapperService.getUserInfo` resolves `sin` and
     `applicationGuid`.

4. **Session rotation and storage continuity:** Once authentication (and
   AccountMapper resolution for iSAMS) succeeds, the callback rotates the
   Express session ID via `session.regenerate({ preserveOriginalId })` to
   defend against session fixation and clear prior session data before storing
   the authenticated session fields, persisting via `session.save()`, clearing
   the per-state binding cookie, and redirecting to the handshake `returnUrl`
   with `Cache-Control: no-store`:
   - On first login or when a different user (`sub`) or issuer (`iss`, when
     present) signs in, `preserveOriginalId` is `false`, so prior session-scoped
     storage is deleted.
   - When the same authenticated user re-authenticates while their Express
     session is still active (including a concurrent second tab completing
     login), `preserveOriginalId` is `true`, extending sliding session-scoped
     storage and recording `originalId` on the rotated session so active
     multi-step flows continue seamlessly. See [Session storage](./session-storage.md).
   - For `isams`, the old session ID is unregistered from `AuthSessionIndex`
     during `session.regenerate()`, and the new session is persisted via
     `session.save()` before being registered in `AuthSessionIndex` (rolling
     back the saved session if indexing fails).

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
