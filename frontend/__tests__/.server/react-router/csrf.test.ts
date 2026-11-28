import { createCookie } from 'react-router';

import { describe, expect, it } from 'vitest';

import { CSRF, CSRFError } from '~/.server/react-router/csrf';
import { CSRF_FORM_DATA_KEY } from '~/constants/csrf-token';
import { HttpStatusCodes } from '~/constants/http-status-codes';
import { isAppError } from '~/errors/app-error';
import { ErrorCodes } from '~/errors/error-codes';

const csrfCookie = createCookie('csrf-test', {
  path: '/',
  httpOnly: true,
  sameSite: 'lax',
});

const csrfSecret = 'test-csrf-secret';

function createRequest(token: string, cookieHeader?: string): Request {
  const headers = new Headers({ 'Content-Type': 'application/x-www-form-urlencoded' });

  if (cookieHeader) {
    headers.set('Cookie', cookieHeader);
  }

  return new Request('https://localhost:3000/en', {
    method: 'POST',
    headers,
    body: new URLSearchParams({ [CSRF_FORM_DATA_KEY]: token }),
  });
}

describe('CSRF token generation and validation', () => {
  it('creates an unpadded Base64URL signature and validates the token', async () => {
    const csrf = new CSRF(csrfCookie, csrfSecret);
    const [token, serializedCookie] = await csrf.commitToken(new Request('https://localhost:3000/en'));

    expect(token.split('.')[1]).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(serializedCookie).not.toBeNull();

    if (!serializedCookie) {
      throw new Error('Expected CSRF cookie to be serialized');
    }

    const request = createRequest(token, serializedCookie.split(';', 1)[0]);

    await expect(csrf.validate(request)).resolves.toBeUndefined();
  });

  it('rejects a token with an invalid signature', async () => {
    const csrf = new CSRF(csrfCookie, csrfSecret);
    const [token, serializedCookie] = await csrf.commitToken(new Request('https://localhost:3000/en'));

    if (!serializedCookie) {
      throw new Error('Expected CSRF cookie to be serialized');
    }

    const [value, signature] = token.split('.');

    if (!value || !signature) {
      throw new Error('Expected the signed CSRF token to contain a value and signature');
    }

    const tamperedSignature = `${signature[0] === 'A' ? 'B' : 'A'}${signature.slice(1)}`;
    const tamperedToken = `${value}.${tamperedSignature}`;
    const request = createRequest(tamperedToken, (await csrfCookie.serialize(tamperedToken)).split(';', 1)[0]);

    const error = await csrf.validate(request).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(CSRFError);
    expect(isAppError(error)).toBe(true);
    expect(error).toMatchObject({
      name: 'AppError',
      errorCode: ErrorCodes.PLT_RTE_CSRF_TOKEN_INVALID,
      httpStatusCode: HttpStatusCodes.FORBIDDEN,
      code: 'tampered_token_in_cookie',
      meta: { csrfErrorCode: 'tampered_token_in_cookie' },
    });
  });
});
