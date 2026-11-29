import { RouterContextProvider, createCookie } from 'react-router';

import { Redacted } from 'effect';
import { describe, expect, it, vi } from 'vitest';

import { getCsrfToken } from '~/.server/context/csrf-token-context';
import { csrfTokenMiddleware } from '~/.server/middlewares/csrf-token';
import { CSRF } from '~/.server/react-router/csrf';
import { CSRF_FORM_DATA_KEY } from '~/constants/csrf-token';

vi.mock(import('~/.server/utils/env-utils'), () => ({
  getEnv: vi.fn().mockReturnValue({
    CSRF_TOKEN_COOKIE_NAME: 'csrf-test',
    CSRF_TOKEN_SECRET: Redacted.make('test-csrf-secret'),
  }),
}));

const csrfCookie = createCookie('csrf-test', { path: '/', httpOnly: true, sameSite: 'lax' });

function createFormRequest(token: string, cookieHeader?: string): Request {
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

function createMiddlewareArgs(request: Request): Parameters<typeof csrfTokenMiddleware>[0] {
  return {
    context: new RouterContextProvider(),
    params: {},
    request,
    url: new URL(request.url),
    pattern: '',
  };
}

describe('csrfTokenMiddleware', () => {
  it('stores the token in context and commits a cookie on safe requests', async () => {
    const args = createMiddlewareArgs(new Request('https://localhost:3000/en'));
    const response = new Response(null, { status: 204 });
    const next = vi.fn(async () => await Promise.resolve(response));

    const result = await csrfTokenMiddleware(args, next);

    expect(next).toHaveBeenCalledOnce();
    expect(result).toBe(response);
    expect(getCsrfToken(args.context)).toMatch(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/);
    expect(response.headers.get('Set-Cookie')).toContain('csrf-test=');
  });

  it('rejects a form submission with a missing CSRF cookie', async () => {
    const next = vi.fn();

    const response = await csrfTokenMiddleware(createMiddlewareArgs(createFormRequest('invalid-token')), next);

    expect(response).toBeInstanceOf(Response);
    expect((response as Response).status).toBe(403);
    expect(next).not.toHaveBeenCalled();
  });

  it('continues a form submission with a valid token and cookie', async () => {
    const [token, serializedCookie] = await new CSRF(csrfCookie, 'test-csrf-secret').commitToken(new Request('https://localhost:3000/en'));

    if (!serializedCookie) {
      throw new Error('Expected CSRF cookie to be serialized');
    }

    const response = new Response(null, { status: 204 });
    const next = vi.fn(async () => await Promise.resolve(response));

    await expect(csrfTokenMiddleware(createMiddlewareArgs(createFormRequest(token, serializedCookie.split(';', 1)[0])), next)).resolves.toBe(response);
    expect(next).toHaveBeenCalledOnce();
  });

  it.each(['padded signature', 'previous secret'])('replaces a cookie with a %s on a safe request', async (scenario) => {
    const secret = scenario === 'previous secret' ? 'previous-secret' : 'test-csrf-secret';
    const [signedToken] = await new CSRF(csrfCookie, secret).commitToken(new Request('https://localhost:3000/en'));
    const oldToken = scenario === 'padded signature' ? `${signedToken}=` : signedToken;
    const oldCookie = (await csrfCookie.serialize(oldToken)).split(';', 1)[0];

    if (!oldCookie) {
      throw new Error('Expected CSRF cookie');
    }

    const rejectedNext = vi.fn();

    const rejected = await csrfTokenMiddleware(createMiddlewareArgs(createFormRequest(oldToken, oldCookie)), rejectedNext);

    expect(rejected).toBeInstanceOf(Response);

    if (!(rejected instanceof Response)) {
      throw new Error('Expected rejection response');
    }

    expect(rejected.status).toBe(403);
    expect(rejectedNext).not.toHaveBeenCalled();

    const args = createMiddlewareArgs(new Request('https://localhost:3000/en', { headers: { Cookie: oldCookie } }));
    const response = new Response(null, { status: 204 });
    await csrfTokenMiddleware(args, async () => await Promise.resolve(response));

    const token = getCsrfToken(args.context);
    const cookie = response.headers.get('Set-Cookie');
    expect(token).not.toBe(oldToken);
    expect(cookie).not.toBeNull();

    if (!cookie) {
      throw new Error('Expected replacement CSRF cookie');
    }

    const next = vi.fn(async () => await Promise.resolve(new Response(null, { status: 204 })));
    const result = await csrfTokenMiddleware(createMiddlewareArgs(createFormRequest(token, cookie.split(';', 1)[0])), next);
    expect(result).toBeInstanceOf(Response);

    if (!(result instanceof Response)) {
      throw new Error('Expected successful response');
    }

    expect(result.status).toBe(204);
    expect(result.headers.get('Set-Cookie')).toBeNull();
    expect(next).toHaveBeenCalledOnce();
  });
});
