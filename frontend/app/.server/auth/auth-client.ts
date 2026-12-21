import { Data } from 'effect';
import type { Redacted, Result } from 'effect';

import type { AuthIdToken, AuthUserInfo } from '~/.server/auth/auth-contracts';

/**
 * Interactive user sign-in provider used by the `/auth/*` routes, selected by `AUTH_PROVIDER`.
 *
 * Distinct from the app-to-app identity client, which acquires service tokens rather than signing in users.
 */
export interface AuthClient {
  /**
   * Non-localized callback pathname handled by this provider (e.g., `/auth/callback` or `/auth/callback/raoidc`).
   */
  readonly callbackPathname: string;

  /**
   * Generates a sign-in request with a fresh state, nonce, and PKCE code verifier.
   *
   * @param redirectUri - The URI the provider redirects the user to after authentication.
   * @param options - Optional sign-in modifiers (for example omitting `max_age` after a failed refresh).
   * @returns The provider authorization URL, and the values to keep server-side for the callback.
   */
  generateSigninRequest(redirectUri: string, options?: GenerateSigninRequestOptions): Promise<SigninRequest>;

  /**
   * Generates a sign-out request.
   *
   * @param args - Provider-neutral sign-out parameters.
   * @returns A URL to redirect the user to for signing out.
   */
  generateSignoutRequest(args: GenerateSignoutRequestArgs): Promise<string>;

  /**
   * Returns the public JSON Web Key Set (`/.well-known/jwks.json`) for this authentication provider.
   */
  getJwks(): Promise<PublicJwks>;

  /**
   * Handles the provider callback and returns a provider-neutral authenticated result.
   *
   * @param args - Parameters for handling the callback.
   */
  handleCallback(args: HandleCallbackArgs): Promise<HandleCallbackResult>;

  /**
   * Verifies an OIDC Back-Channel Logout `logout_token` JWT.
   * Providers that do not support back-channel logout return `Result.fail(new BackchannelLogoutUnsupportedError())`.
   */
  verifyBackchannelLogoutToken(logoutToken: string): Promise<Result.Result<VerifiedBackchannelLogoutToken, VerifyBackchannelLogoutTokenError>>;

  /**
   * Exchanges a rotating refresh token (`grant_type=refresh_token`) for fresh provider tokens.
   * Providers that do not support refresh return `Result.fail(new RefreshSessionUnsupportedError())`.
   */
  refreshSession(args: RefreshSessionArgs): Promise<Result.Result<RefreshedSessionResult, RefreshSessionError>>;
}

/**
 * Parameters for refreshing an authenticated session via `grant_type=refresh_token`.
 */
export interface RefreshSessionArgs {
  readonly refreshToken: Redacted.Redacted<string>;
  readonly expectedSubject: string;
  readonly expectedAuthTime?: number;
}

/**
 * Validated tokens returned by a refresh token exchange.
 */
export interface RefreshedSessionResult {
  readonly accessToken: string;
  readonly accessTokenExpiresAt?: number;
  readonly authTime?: number;
  readonly idTokenExpiresAt?: number;
  readonly idTokenRaw?: string;
  readonly refreshToken?: string;
  readonly sid?: string;
}

/**
 * Error returned when the active {@link AuthClient} does not support refresh token rotation.
 */
export class RefreshSessionUnsupportedError extends Data.TaggedError('RefreshSessionUnsupportedError') {}

/**
 * Error returned when the provider rejects a refresh token with `invalid_grant`.
 */
export class RefreshTokenInvalidGrantError extends Data.TaggedError('RefreshTokenInvalidGrantError') {}

/**
 * Error returned when a refresh token exchange fails due to transport, server, or token validation errors.
 */
export class RefreshTokenFailedError extends Data.TaggedError('RefreshTokenFailedError')<{
  readonly reason: string;
  /** True when the failure is fatal for the refresh grant or session integrity (HTTP 400/401, OAuth client/request errors, or ID token claim validation failures). */
  readonly fatal?: boolean;
}> {}

/**
 * Typed failure reasons returned by {@link AuthClient} `refreshSession`.
 */
export type RefreshSessionError = RefreshSessionUnsupportedError | RefreshTokenInvalidGrantError | RefreshTokenFailedError;

/**
 * Validated claims extracted from an OIDC Back-Channel Logout 1.0 `logout_token`.
 */
export interface VerifiedBackchannelLogoutToken {
  readonly jti: string;
  readonly iat: number;
  readonly sid?: string;
  readonly sub?: string;
  /** Recommended TTL in seconds for `jti` replay deduplication (`maxAge + clockTolerance`). */
  readonly dedupTtlSeconds: number;
}

/**
 * Error returned when the active {@link AuthClient} does not support OIDC Back-Channel Logout.
 */
export class BackchannelLogoutUnsupportedError extends Data.TaggedError('BackchannelLogoutUnsupportedError') {}

/**
 * Error returned when a `logout_token` fails OIDC Back-Channel Logout 1.0 signature or claim validation.
 */
export class InvalidLogoutTokenError extends Data.TaggedError('InvalidLogoutTokenError')<{
  readonly reason: string;
}> {}

/**
 * Error returned when discovery or JWKS retrieval prevents verifying a `logout_token`.
 */
export class LogoutTokenVerificationFailedError extends Data.TaggedError('LogoutTokenVerificationFailedError')<{
  readonly reason: string;
}> {}

/**
 * Typed failure reasons returned by {@link AuthClient} `verifyBackchannelLogoutToken`.
 */
export type VerifyBackchannelLogoutTokenError = BackchannelLogoutUnsupportedError | InvalidLogoutTokenError | LogoutTokenVerificationFailedError;

/**
 * Public JsonWebKey published on `/.well-known/jwks.json`, always including a `kid`.
 */
export interface PublicJwk extends JsonWebKey {
  kid: string;
}

/**
 * RFC 7517 JSON Web Key Set containing the application's public keys.
 */
export interface PublicJwks {
  readonly keys: readonly PublicJwk[];
}

/**
 * Provider-neutral parameters for generating a sign-out request.
 */
export interface GenerateSignoutRequestArgs {
  /** The authenticated ID token claims (e.g., `sid` for legacy RAOIDC `shared_session_id`). */
  readonly idToken: AuthIdToken;
  /** The raw signed ID token JWT (`id_token_hint`), when stored in the session. */
  readonly idTokenRaw?: string;
  /** The locale for the sign-out pages. */
  readonly locale: AppLocale;
}

/**
 * Optional modifiers when generating a sign-in request.
 */
export interface GenerateSigninRequestOptions {
  /**
   * When true, omits `max_age` from the authorization request (WP-02-M4b Section 9.3.1: omit after a failed
   * refresh `invalid_grant` so active SSO is re-evaluated without forcing redundant re-authentication).
   */
  readonly omitMaxAge?: boolean;
}

/**
 * Parameters for handling the provider callback.
 */
export interface HandleCallbackArgs {
  /** The callback request URL, including the provider's query parameters. */
  requestUrl: URL;
  /** The PKCE code verifier saved when the sign-in request was generated. */
  codeVerifier: string;
  /** The `max_age` in seconds sent on the sign-in request, when authentication freshness must be validated via `auth_time`. */
  expectedMaxAge?: number;
  /** The state saved when the sign-in request was generated. */
  expectedState: string;
  /** The nonce saved when the sign-in request was generated. */
  expectedNonce: string;
  /** The redirect URI sent in the sign-in request. */
  redirectUri: string;
}

/**
 * Provider-neutral authenticated callback result consumed by `/auth/callback`.
 *
 * Only an `authenticated` outcome may be stored in the session. Providers that return an
 * `accessToken` have it persisted server-side (and forwarded to `AccountMapperService` when bound
 * and `userInfoToken.sin` is not yet populated).
 */
export interface HandleCallbackResult {
  /** Indicates the provider authenticated the user. */
  readonly outcome: 'authenticated';
  /** Provider-neutral ID token claims (`sub`, optional `sid`, optional `locale`) for session storage. */
  readonly idToken: AuthIdToken;
  /** Normalized user information claims (including `sin` when supplied directly by the provider). */
  readonly userInfoToken: AuthUserInfo;
  /** Optional server-side access token to persist in the session (and forward to AccountMapper if bound). */
  readonly accessToken?: string;
  /** Epoch timestamp in milliseconds when `accessToken` expires, when `expires_in` was returned. */
  readonly accessTokenExpiresAt?: number;
  /** Epoch timestamp in milliseconds when the user authenticated at the provider (`auth_time * 1000`), when present. */
  readonly authTime?: number;
  /** Epoch timestamp in milliseconds when the stored ID token expires (`exp * 1000`), when present. */
  readonly idTokenExpiresAt?: number;
  /** Raw signed ID token JWT (for `id_token_hint` during RP-initiated logout). */
  readonly idTokenRaw?: string;
  /** Optional rotating refresh token issued by the provider. */
  readonly refreshToken?: string;
  /** Optional maximum absolute session lifetime in seconds (enables 3-tier immutable ceiling enforcement). */
  readonly sessionMaxLifetimeSeconds?: number;
  /** Optional `sso_correlation_id` claim extracted for AccountMapper and `auth.session-created` audit correlation. */
  readonly ssoCorrelationId?: string;
}

/**
 * Details of a sign-in request.
 */
export interface SigninRequest {
  /** The provider URL that starts sign-in. */
  authUrl: URL;
  /** The PKCE code verifier. */
  codeVerifier: string;
  /** The `max_age` in seconds sent on the authorization request, when authentication freshness was requested. */
  maxAge?: number;
  /** The state that ties the callback to this request. */
  state: string;
  /** The nonce the ID token must echo on callback. */
  nonce: string;
}
