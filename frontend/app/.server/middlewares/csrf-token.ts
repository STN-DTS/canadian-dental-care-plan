/**
 * CSRF token protection for form submissions.
 *
 * The middleware stores the token in a cookie and validates the matching token
 * submitted in form data. Optional cookie-signing and token-signing secrets are
 * configured independently through server environment variables.
 *
 * Token generation and CSRF-token HMAC signatures use Node's built-in crypto
 * module.
 *
 * Adapted from remix-utils by Sergio Xalambrí under MIT; see
 * frontend/THIRD-PARTY-NOTICES.md.
 *
 * @see https://github.com/sergiodxa/remix-utils/blob/777bbf39c2a131633925aa4963af20abfccf620a/src/server/middleware/csrf-token.ts
 */

import { createCookie } from 'react-router';
import type { MiddlewareFunction } from 'react-router';

import { ATTR_ERROR_TYPE } from '@opentelemetry/semantic-conventions';
import { Redacted } from 'effect';

import { csrfTokenContext } from '~/.server/context/csrf-token-context';
import { createLogger } from '~/.server/logging/logger-factory';
import { CSRF, CSRFError } from '~/.server/react-router/csrf';
import { getEnv } from '~/.server/utils/env-utils';

const log = createLogger('middleware/csrf-token');

const SAFE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);

const { CSRF_TOKEN_COOKIE_NAME, CSRF_TOKEN_COOKIE_SECRET, CSRF_TOKEN_SECRET } = getEnv();

const csrfCookie = createCookie(CSRF_TOKEN_COOKIE_NAME, {
  path: '/',
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  secrets: CSRF_TOKEN_COOKIE_SECRET ? [Redacted.value(CSRF_TOKEN_COOKIE_SECRET)] : undefined,
  sameSite: 'lax',
});

const csrf = new CSRF(csrfCookie, CSRF_TOKEN_SECRET && Redacted.value(CSRF_TOKEN_SECRET));

/**
 * Adds the CSRF token to route context, validates unsafe form submissions, and
 * includes a new token cookie in the downstream response when needed.
 */
export const csrfTokenMiddleware: MiddlewareFunction<Response> = async ({ request, context }, next) => {
  const [token, cookieHeader] = await csrf.commitToken(request);

  context.set(csrfTokenContext, token);

  if (!SAFE_METHODS.has(request.method.toUpperCase()) && isFormData(request)) {
    try {
      await csrf.validate(request);
    } catch (error) {
      if (error instanceof CSRFError) {
        log.debug('Invalid CSRF token', { [ATTR_ERROR_TYPE]: 'invalid_csrf_token' });
        return new Response('Invalid CSRF token', { status: 403 });
      }

      throw error;
    }
  }

  const response = await next();

  if (cookieHeader) {
    response.headers.append('Set-Cookie', cookieHeader);
  }

  return response;
};

function isFormData(request: Request): boolean {
  const contentType = (request.headers.get('content-type') ?? '').toLowerCase();

  return contentType.includes('multipart/form-data') || contentType.includes('application/x-www-form-urlencoded');
}
