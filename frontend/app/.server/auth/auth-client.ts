import { Data } from 'effect';
import type { Redacted, Result } from 'effect';

import type { AuthIdToken, AuthUserInfo } from '~/.server/auth/auth-contracts';
import type { IsamsUserInfoClaims } from '~/.server/auth/isams-userinfo-schema';

/**
 * Interactive user sign-in provider used by the `/auth/*` routes, selected by `AUTH_PROVIDER`.
 *
 * Distinct from the app-to-app identity client, which acquires service tokens rather than signing in users.
 */
export interface AuthClient {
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
   * @param args - Provider-specific parameters for the sign-out request, discriminated by `provider`.
   * @returns A URL to redirect the user to for signing out.
   */
  generateSignoutRequest(args: GenerateSignoutRequestArgs): Promise<string>;

  /**
   * Returns the public JSON Web Key Set (`/.well-known/jwks.json`) for this authentication provider.
   */
  getJwks(): Promise<PublicJwks>;

  /**
   * Handles the provider callback.
   *
   * @param args - Parameters for handling the callback.
   * @returns The authenticated callback result, discriminated by `provider`.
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
}> {}

/**
 * Typed failure reasons returned by {@link AuthClient.refreshSession}.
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
 * Typed failure reasons returned by {@link AuthClient.verifyBackchannelLogoutToken}.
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
 * Parameters for generating a RAOIDC sign-out request.
 */
export interface RaoidcGenerateSignoutRequestArgs {
  /** Identifies the target authentication provider. */
  readonly provider: 'raoidc';
  /** The provider session ID to end (`shared_session_id`). */
  readonly sessionId: string;
  /** The locale for the sign-out pages. */
  readonly locale: AppLocale;
}

/**
 * Parameters for generating an iSAMS RP-initiated sign-out request.
 */
export interface IsamsGenerateSignoutRequestArgs {
  /** Identifies the target authentication provider. */
  readonly provider: 'isams';
  /** The raw signed ID token JWT (`id_token_hint`), when stored in the session. */
  readonly idTokenRaw?: string;
  /** The locale for selecting the post-logout intermediary SLO URI. */
  readonly locale: AppLocale;
}

/**
 * Parameters for generating a sign-out request, discriminated by `provider`.
 */
export type GenerateSignoutRequestArgs = RaoidcGenerateSignoutRequestArgs | IsamsGenerateSignoutRequestArgs;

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
 * RAOIDC signed in a CDCP user. Only an `authenticated` outcome may be stored in the session.
 * RAOIDC returns `sin` directly inside `userInfoToken`.
 */
export interface RaoidcAuthenticatedCallbackResult {
  /** Identifies the provider that produced this callback result. */
  readonly provider: 'raoidc';
  /** The access token issued by RAOIDC. */
  readonly accessToken: string;
  /** The ID token issued by RAOIDC. */
  readonly idToken: AuthIdToken;
  /** Indicates the provider authenticated the user. */
  readonly outcome: 'authenticated';
  /** The user information token (includes `sin` for RAOIDC). */
  readonly userInfoToken: AuthUserInfo;
}

/**
 * iSAMS completed a verified code exchange and encrypted UserInfo decryption.
 * Discriminated by `provider: 'isams'` so callers can handle iSAMS-specific post-authentication steps.
 */
export interface IsamsAuthenticatedCallbackResult {
  /** Identifies the provider that produced this callback result. */
  readonly provider: 'isams';
  /** The access token issued by iSAMS. Keep server-side only; never expose in browser responses or logs. */
  readonly accessToken: string;
  /** Epoch timestamp in milliseconds when `accessToken` expires, when `expires_in` was returned. */
  readonly accessTokenExpiresAt?: number;
  /** Epoch timestamp in milliseconds when the user authenticated at iSAMS (`auth_time * 1000`), when present. */
  readonly authTime?: number;
  /** Whether UserInfo contained ILoA2-proofed claims; self-asserted profile claims do not satisfy this check. */
  readonly hasVerifiedClaims: boolean;
  /** Provider-neutral ID token claims (`sub`, `sid`, optional `locale`) for session storage. */
  readonly idToken: AuthIdToken;
  /** Epoch timestamp in milliseconds when the stored ID token expires (`exp * 1000`), when present. */
  readonly idTokenExpiresAt?: number;
  /** Raw signed ID token JWT (for `id_token_hint` during RP-initiated logout). */
  readonly idTokenRaw: string;
  /** The provider issuer identifier from the validated OIDC discovery metadata. */
  readonly issuer: string;
  /** Indicates the provider authenticated the user. */
  readonly outcome: 'authenticated';
  /** Optional refresh token issued by iSAMS, when enabled on the client registration. */
  readonly refreshToken?: string;
  /** Optional `sso_correlation_id` claim extracted from the ID token or decrypted UserInfo for AccountMapper and audit correlation. */
  readonly ssoCorrelationId?: string;
  /** Decrypted and validated iSAMS UserInfo claims (separating `profile` from `verifiedClaims`). */
  readonly userInfo: IsamsUserInfoClaims;
  /** True when the encrypted UserInfo response was fetched, decrypted, and matched to the ID token subject. */
  readonly userInfoVerified: boolean;
}

/**
 * Result of handling the provider callback, discriminated by `provider`.
 */
export type HandleCallbackResult = RaoidcAuthenticatedCallbackResult | IsamsAuthenticatedCallbackResult;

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
