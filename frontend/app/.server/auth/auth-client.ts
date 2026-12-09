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
   * @returns The provider authorization URL, and the values to keep server-side for the callback.
   */
  generateSigninRequest(redirectUri: string): Promise<SigninRequest>;

  /**
   * Generates a sign-out request.
   *
   * @param args - Provider-specific parameters for the sign-out request, discriminated by `provider`.
   * @returns A URL to redirect the user to for signing out.
   */
  generateSignoutRequest(args: GenerateSignoutRequestArgs): Promise<string>;

  /**
   * Handles the provider callback.
   *
   * @param args - Parameters for handling the callback.
   * @returns The authenticated callback result, discriminated by `provider`.
   */
  handleCallback(args: HandleCallbackArgs): Promise<HandleCallbackResult>;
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
 * Parameters for handling the provider callback.
 */
export interface HandleCallbackArgs {
  /** The callback request URL, including the provider's query parameters. */
  requestUrl: URL;
  /** The PKCE code verifier saved when the sign-in request was generated. */
  codeVerifier: string;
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
  /** Whether UserInfo contained ILoA2-proofed claims; self-asserted profile claims do not satisfy this check. */
  readonly hasVerifiedClaims: boolean;
  /** Provider-neutral ID token claims (`sub`, `sid`, optional `locale`) for session storage. */
  readonly idToken: AuthIdToken;
  /** Raw signed ID token JWT (for `id_token_hint` during RP-initiated logout). */
  readonly idTokenRaw: string;
  /** The provider issuer identifier from the validated OIDC discovery metadata. */
  readonly issuer: string;
  /** Indicates the provider authenticated the user. */
  readonly outcome: 'authenticated';
  /** Optional refresh token issued by iSAMS, when enabled on the client registration. */
  readonly refreshToken?: string;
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
  /** The state that ties the callback to this request. */
  state: string;
  /** The nonce the ID token must echo on callback. */
  nonce: string;
}
