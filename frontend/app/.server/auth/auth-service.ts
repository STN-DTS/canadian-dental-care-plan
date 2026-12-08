import type { Option } from 'effect';

import type { AuthIdToken, AuthUserInfo } from '~/.server/auth/auth-contracts';
import type { AccountMapperUserInfoResponseDto } from '~/.server/domain/dtos';

/**
 * Interactive user sign-in provider used by the `/auth/*` routes, selected by `AUTH_PROVIDER`.
 *
 * Distinct from the app-to-app identity client, which acquires service tokens rather than signing in users.
 */
export interface AuthService {
  /**
   * Generates a sign-in request with a fresh state and PKCE code verifier (and nonce, when the provider returns one).
   *
   * @param redirectUri - The URI the provider redirects the user to after authentication.
   * @returns The provider authorization URL, and the values to keep server-side for the callback.
   */
  generateSigninRequest(redirectUri: string): Promise<SigninRequest>;

  /**
   * Generates a sign-out request.
   *
   * @param args - Parameters for the sign-out request.
   * @returns A URL to redirect the user to for signing out.
   */
  generateSignoutRequest(args: GenerateSignoutRequestArgs): string;

  /**
   * Handles the provider callback.
   *
   * @param args - Parameters for handling the callback.
   * @returns The callback outcome. Check `outcome` before using it: only `authenticated` carries a signed-in user.
   */
  handleCallback(args: HandleCallbackArgs): Promise<HandleCallbackResult>;
}

/**
 * Parameters for generating a sign-out request.
 */
export interface GenerateSignoutRequestArgs {
  /** The provider session ID to end. */
  sessionId: string;
  /** The locale for the sign-out pages. */
  locale: AppLocale;
}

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
  /** The nonce saved when the sign-in request was generated. Required by providers that return one. */
  expectedNonce?: string;
  /** The redirect URI sent in the sign-in request. */
  redirectUri: string;
}

/**
 * The provider signed in a CDCP user. Only this outcome may be stored in the session.
 */
export interface AuthenticatedCallbackResult {
  readonly outcome: 'authenticated';
  /** The access token issued by the provider. */
  readonly accessToken: string;
  /** The ID token issued by the provider. */
  readonly idToken: AuthIdToken;
  /** The user information token. */
  readonly userInfoToken: AuthUserInfo;
}

/**
 * The provider completed a verified code exchange and UserInfo decryption, but no CDCP user was authenticated
 * (iSAMS connectivity proof). The optional AccountMapper identity is server-only; `authenticated: false`
 * keeps it from being treated as a signed-in user.
 */
export interface ConnectivityVerifiedCallbackResult {
  /** Identifies a successful connectivity check, not an authenticated CDCP session. */
  readonly outcome: 'connectivity-verified';
  /** Always false: this outcome must not grant access to protected routes or create an authenticated session. */
  readonly authenticated: false;
  /** The provider issuer identifier from the validated OIDC discovery metadata. */
  readonly issuer: string;
  /** True when the encrypted UserInfo response was fetched, decrypted, and matched to the ID token subject. */
  readonly userInfoVerified: boolean;
  /** Whether UserInfo contained ILoA2-proofed claims; self-asserted profile claims do not satisfy this check. */
  readonly hasVerifiedClaims: boolean;
  /**
   * Server-only AccountMapper userinfo containing the stable application GUID, redacted SIN, and optional UID.
   * `Option.none()` means AccountMapper was not requested; request or validation failures throw instead.
   * Never include this field in the browser response or treat its presence as authentication.
   */
  readonly account: Option.Option<AccountMapperUserInfoResponseDto>;
}

/**
 * Result of handling the provider callback, discriminated by `outcome`.
 */
export type HandleCallbackResult = AuthenticatedCallbackResult | ConnectivityVerifiedCallbackResult;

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
  /**
   * The nonce the ID token must echo, when the caller must keep it for the callback. RAOIDC does not return one.
   */
  nonce?: string;
}
