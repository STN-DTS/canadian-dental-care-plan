/**
 * Adapted from remix-utils by Sergio Xalambrí under MIT; see frontend/THIRD-PARTY-NOTICES.md.
 *
 * @see https://github.com/sergiodxa/remix-utils/blob/777bbf39c2a131633925aa4963af20abfccf620a/src/server/csrf.ts
 */

import type { Cookie } from 'react-router';

import { Buffer } from 'node:buffer';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import { getCorrelationId } from '~/.server/context/correlation-context';
import { CSRF_FORM_DATA_KEY } from '~/constants/csrf-token';
import { HttpStatusCodes } from '~/constants/http-status-codes';
import { AppError } from '~/errors/app-error';
import { ErrorCodes } from '~/errors/error-codes';

/** Reason a CSRF token failed validation. */
export type CSRFErrorCode = 'missing_token_in_cookie' | 'tampered_token_in_cookie' | 'missing_token_in_body' | 'mismatched_token';

/** Error raised when a CSRF token is missing, invalid, or does not match. */
export class CSRFError extends AppError {
  public readonly code: CSRFErrorCode;

  /**
   * Creates an HTTP 403 error for a CSRF validation failure.
   *
   * @param code - Machine-readable reason for the validation failure.
   * @param message - Description of the validation failure.
   */
  constructor(code: CSRFErrorCode, message: string) {
    super(message, ErrorCodes.PLT_RTE_CSRF_TOKEN_INVALID, {
      correlationId: getCorrelationId(),
      httpStatusCode: HttpStatusCodes.FORBIDDEN,
      meta: { csrfErrorCode: code },
    });
    this.code = code;
  }
}

const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * Stores a random CSRF token in a cookie and validates the matching form token.
 * Tokens are signed with HMAC-SHA256 when a secret is configured.
 */
export class CSRF {
  private readonly cookie: Cookie;
  private readonly secret?: string;

  /**
   * @param cookie - Cookie used to read and persist the CSRF token.
   * @param secret - Optional secret used to sign token values with HMAC-SHA256.
   */
  constructor(cookie: Cookie, secret?: string) {
    this.cookie = cookie;
    this.secret = secret;
  }

  /**
   * Returns the existing cookie token if its signature is valid, or creates a new
   * token and serialized cookie. Signature validation is skipped without a secret.
   *
   * @param request - Request whose cookie header may contain an existing token.
   * @returns A tuple containing the token and a serialized cookie header, or `null` in the
   * second position when no cookie needs to be set.
   */
  async commitToken(request: Request): Promise<readonly [string, string | null]> {
    const existingToken = await this.parseCookie(request);

    if (existingToken !== undefined && this.verifySignature(existingToken)) {
      return [existingToken, null];
    }

    const value = randomBytes(32).toString('base64url');
    const token = this.secret ? `${value}.${this.sign(value)}` : value;

    return [token, await this.cookie.serialize(token)];
  }

  /**
   * Validates that the submitted form token matches the cookie token.
   *
   * @param request - Request containing the CSRF cookie and submitted form data.
   * @throws {CSRFError} If either token is missing, the cookie token is invalid, or the tokens differ.
   */
  async validate(request: Request): Promise<void> {
    const cookieToken = await this.parseCookie(request);

    if (cookieToken === undefined) {
      throw new CSRFError('missing_token_in_cookie', "Can't find CSRF token in cookie.");
    }

    if (!this.verifySignature(cookieToken)) {
      throw new CSRFError('tampered_token_in_cookie', 'Tampered CSRF token in cookie.');
    }

    const formToken = (await request.clone().formData()).get(CSRF_FORM_DATA_KEY);

    if (!formToken) {
      throw new CSRFError('missing_token_in_body', "Can't find CSRF token in body.");
    }

    if (formToken !== cookieToken) {
      throw new CSRFError('mismatched_token', "Can't verify CSRF token authenticity.");
    }
  }

  private async parseCookie(request: Request): Promise<string | undefined> {
    const token: unknown = await this.cookie.parse(request.headers.get('cookie'));

    return typeof token === 'string' && token ? token : undefined;
  }

  private sign(value: string): string {
    return createHmac('sha256', this.secret ?? '')
      .update(value)
      .digest('base64url');
  }

  private verifySignature(token: string): boolean {
    if (!this.secret) {
      return true;
    }

    const [value, signature, ...extraParts] = token.split('.');

    if (!value || !signature || extraParts.length > 0 || !SIGNATURE_PATTERN.test(signature)) {
      return false;
    }

    return timingSafeEqual(Buffer.from(signature, 'base64url'), Buffer.from(this.sign(value), 'base64url'));
  }
}
