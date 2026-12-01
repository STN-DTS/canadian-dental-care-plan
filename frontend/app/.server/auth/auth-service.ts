import type { IdToken, UserinfoToken } from '~/.server/utils/raoidc-utils';

/**
 * Interactive user sign-in provider used by the `/auth/*` routes, selected by `AUTH_PROVIDER`.
 *
 * Distinct from the app-to-app identity client, which acquires service tokens rather than signing in users.
 */
export interface AuthService {
  /**
   * Generates a sign-in request.
   *
   * @param redirectUri - The URI the provider redirects the user to after authentication.
   * @returns The provider authorization URL, and the PKCE code verifier and state to keep for the callback.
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
   * @returns The access token, ID token and user information token.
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
  /** The redirect URI sent in the sign-in request. */
  redirectUri: string;
}

/**
 * Result of handling the provider callback.
 */
export interface HandleCallbackResult {
  /** The access token issued by the provider. */
  accessToken: string;
  /** The ID token issued by the provider. */
  idToken: IdToken;
  /** The user information token. */
  userInfoToken: UserinfoToken;
}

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
}
