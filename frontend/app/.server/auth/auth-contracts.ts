/**
 * Provider-neutral claims required by authenticated application sessions.
 */
export interface AuthIdToken extends Record<string, unknown> {
  sid?: string;
  sub: string;
  locale?: string;
}

/**
 * User information required by authenticated application sessions.
 */
export interface AuthUserInfo extends Record<string, unknown> {
  sub: string;
  birthdate?: string;
  locale?: string;
  sin?: string;
  mocked?: boolean;
}
