import { RouterContextProvider } from 'react-router';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { AppContainerProvider } from '~/.server/app-container-provider';
import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import { userContext } from '~/.server/context/user-context';
import { authMiddleware } from '~/.server/middlewares/auth';
import type { SecurityHandler } from '~/.server/routes/security';
import type { Session } from '~/.server/web/session';

describe('authMiddleware', () => {
  const session = mock<Session>();
  const securityHandler = mock<SecurityHandler>();
  const appContainer = mock<AppContainerProvider>();

  beforeEach(() => {
    vi.resetAllMocks();
    appContainer.get.calledWith(TYPES.SecurityHandler).mockReturnValue(securityHandler);
    session.get.calledWith('idToken').mockReturnValue({ sid: 'session-123', sub: 'user-123' });
    session.get.calledWith('userInfoToken').mockReturnValue({
      birthdate: '1990-01-01',
      locale: 'fr',
      mocked: true,
      sin: '999999999',
      sub: 'user-123',
    });
  });

  function createMiddlewareArgs(url: URL, method = 'GET'): Parameters<typeof authMiddleware>[0] {
    const context = new RouterContextProvider();
    context.set(appContext, { appContainer, session });

    return {
      context,
      params: {},
      request: new Request(url, { method }),
      url,
      pattern: '',
    };
  }

  it('validates session and continues to next middleware', async () => {
    const url = new URL('https://localhost:3000/fr/protege/documents?ref=header');
    const response = new Response(null, { status: 204 });
    const next = vi.fn().mockResolvedValue(response);
    const args = createMiddlewareArgs(url);

    const result = await authMiddleware(args, next);

    expect(securityHandler.validateAuthSession).toHaveBeenCalledOnce();
    expect(securityHandler.validateAuthSession).toHaveBeenCalledWith({ requestUrl: url, session });
    expect(args.context.get(userContext)).toEqual({
      birthdate: '1990-01-01',
      id: 'user-123',
      locale: 'fr',
      mocked: true,
      sin: '999999999',
    });
    expect(next).toHaveBeenCalledOnce();
    expect(result).toBe(response);
  });

  it('propagates authentication failure without continuing', async () => {
    const url = new URL('https://localhost:3000/en/protected/profile?return=documents');
    const error = new Response(null, { status: 302 });
    const next = vi.fn();
    securityHandler.validateAuthSession.mockRejectedValue(error);

    await expect(authMiddleware(createMiddlewareArgs(url), next)).rejects.toBe(error);

    expect(next).not.toHaveBeenCalled();
  });

  it('validates session for action requests', async () => {
    const url = new URL('https://localhost:3000/en/protected/profile/contact');
    const next = vi.fn().mockResolvedValue(undefined);

    await authMiddleware(createMiddlewareArgs(url, 'POST'), next);

    expect(securityHandler.validateAuthSession).toHaveBeenCalledWith({ requestUrl: url, session });
    expect(next).toHaveBeenCalledOnce();
  });

  it.each([
    ['mismatched subjects', { sid: 'session-123', sub: 'different-user' }, { sub: 'user-123', sin: '999999999' }, 'Expected idToken.sub to match userInfoToken.sub'],
    ['missing SIN', { sid: 'session-123', sub: 'user-123' }, { sub: 'user-123' }, 'Expected userInfoToken.sin to be defined'],
  ])('rejects authenticated session data with %s', async (_case, idToken, userInfoToken, message) => {
    const url = new URL('https://localhost:3000/en/protected/profile');
    const next = vi.fn();
    session.get.calledWith('idToken').mockReturnValue(idToken);
    session.get.calledWith('userInfoToken').mockReturnValue(userInfoToken);

    await expect(authMiddleware(createMiddlewareArgs(url), next)).rejects.toThrow(message);

    expect(next).not.toHaveBeenCalled();
  });
});
