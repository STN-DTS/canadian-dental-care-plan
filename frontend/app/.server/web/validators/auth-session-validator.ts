import type { Session } from '~/.server/web/session';

/**
 * Parameters for validating an authenticated application session.
 */
export interface ValidateAuthSessionParams {
  session: Session;
}

/**
 * Result of validating an authenticated application session.
 */
export type ValidateAuthSessionResult = { isValid: true } | { isValid: false; errorMessage: string };

/**
 * Provider-neutral validation contract for authenticated application sessions.
 */
export interface AuthSessionValidator {
  validateAuthSession(params: ValidateAuthSessionParams): Promise<ValidateAuthSessionResult>;
}
