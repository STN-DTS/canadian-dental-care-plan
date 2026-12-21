/**
 * Documented hCaptcha siteverify error codes.
 * @see https://docs.hcaptcha.com/#siteverify-error-codes-table
 */
export type HCaptchaErrorCode =
  | 'missing-input-secret'
  | 'invalid-input-secret'
  | 'missing-input-response'
  | 'invalid-input-response'
  | 'expired-input-response'
  | 'already-seen-response'
  | 'invalid-or-already-seen-response'
  | 'bad-request'
  | 'missing-remoteip'
  | 'invalid-remoteip'
  | 'not-using-dummy-passcode'
  | 'sitekey-secret-mismatch';

/**
 * hCaptcha siteverify error codes caused by server-side configuration rather than client token tampering.
 * Used both to fail open during applicant verification (avoiding mass lockout on secret rotation mistakes)
 * and to fail `/api/health` checks so misconfigured credentials are surfaced immediately.
 */
export const HCAPTCHA_CONFIGURATION_ERROR_CODES: ReadonlySet<HCaptchaErrorCode> = new Set([
  'missing-input-secret', //
  'invalid-input-secret',
  'bad-request',
  'missing-remoteip',
  'not-using-dummy-passcode',
  'sitekey-secret-mismatch',
]);

/**
 * Represents a Data Transfer Object (DTO) for an hCaptcha verify request.
 */
export type HCaptchaVerifyRequestDto = Readonly<{
  /** The user's hCaptcha response token to verify. */
  hCaptchaResponse: string;

  /** The user's IP address. */
  ipAddress?: string;
}>;

/**
 * Represents a Data Transfer Object (DTO) for an hCaptcha verify response.
 */
export type HCaptchaVerifyResponseDto = Readonly<{
  /** Whether the hCaptcha response is successfully verified. */
  success: boolean;

  /** The score denoting malicious activity. */
  score?: number;

  /** Allowlisted hCaptcha error codes returned when verification fails. */
  errorCodes?: readonly HCaptchaErrorCode[];
}>;
