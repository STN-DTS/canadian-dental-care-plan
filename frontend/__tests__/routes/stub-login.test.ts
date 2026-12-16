// @vitest-environment node

import { RouterContextProvider } from 'react-router';

import { Option } from 'effect';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { AppContainerProvider } from '~/.server/app-container-provider';
import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import type { SecurityHandler } from '~/.server/routes/security/security-handler';
import type { IdToken, UserinfoToken } from '~/.server/utils/raoidc-utils';
import type { Session } from '~/.server/web/session';
import { action } from '~/routes/public/stub-login';

vi.mock(import('~/.server/utils/locale-utils'), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    getFixedT: vi.fn().mockResolvedValue(((key: unknown) => String(key)) as Awaited<ReturnType<typeof actual.getFixedT>>),
  };
});

function createStubLoginRequest(overrides?: { sin?: string; sid?: string; sub?: string }) {
  const formData = new FormData();
  formData.set('sin', overrides?.sin ?? '800 000 002');
  formData.set('destinationRouteId', 'protected/application/index');
  formData.set('sid', overrides?.sid ?? '00000000-0000-0000-0000-000000000001');
  formData.set('sub', overrides?.sub ?? '00000000-0000-0000-0000-000000000002');

  const url = new URL('https://example.test/en/stub-login');
  const request = new Request(url, { method: 'POST', body: formData });
  return { request, url };
}

describe('stub-login action', () => {
  let appContainer: ReturnType<typeof mock<AppContainerProvider>>;
  let securityHandler: ReturnType<typeof mock<SecurityHandler>>;
  let session: ReturnType<typeof mock<Session>>;

  beforeEach(() => {
    vi.clearAllMocks();
    securityHandler = mock<SecurityHandler>();
    appContainer = mock<AppContainerProvider>();
    appContainer.get.calledWith(TYPES.SecurityHandler).mockReturnValue(securityHandler);
    session = mock<Session>();
    session.find.mockReturnValue(Option.none());
  });

  it('regenerates, sets tokens, and saves the session before returning redirectDocument', async () => {
    const order: string[] = [];
    session.regenerate.mockImplementation(async () => {
      order.push('regenerate');
      await Promise.resolve();
    });
    session.set.mockImplementation((key) => {
      order.push(`set:${key}`);
    });
    session.save.mockImplementation(async () => {
      order.push('save');
      await Promise.resolve();
    });

    const context = new RouterContextProvider();
    context.set(appContext, { appContainer, session });
    const { request, url } = createStubLoginRequest();

    const response = await action({ context, params: { lang: 'en' }, request, url, pattern: '/en/stub-login' });

    expect(securityHandler.validateFeatureEnabled).toHaveBeenCalledExactlyOnceWith('stub-login');
    expect(session.regenerate).toHaveBeenCalledExactlyOnceWith({ preserveOriginalId: false });
    expect(order).toEqual(['regenerate', 'set:idToken', 'set:userInfoToken', 'save']);
    expect(response).toBeInstanceOf(Response);
    expect((response as Response).status).toBe(302);
    expect((response as Response).headers.get('X-Remix-Reload-Document')).toBe('true');
    expect((response as Response).headers.get('Location')).toBe('/en/protected/application');
  });

  it('preserves session storage only when re-authenticating the same mocked sub and SIN', async () => {
    const existingSession = mock<Session>({ id: 'original-sid' });
    existingSession.find.mockImplementation(((key: string) => {
      if (key === 'idToken') {
        return Option.some({ sub: '00000000-0000-0000-0000-000000000002' } as IdToken);
      }

      if (key === 'userInfoToken') {
        return Option.some({ sin: '800000002', mocked: true } as UserinfoToken);
      }

      return Option.none();
    }) as Session['find']);

    const context = new RouterContextProvider();
    context.set(appContext, { appContainer, session: existingSession });
    const { request, url } = createStubLoginRequest();

    await action({ context, params: { lang: 'en' }, request, url, pattern: '/en/stub-login' });

    expect(existingSession.regenerate).toHaveBeenCalledExactlyOnceWith({ preserveOriginalId: true });
    expect(existingSession.save).toHaveBeenCalledOnce();
  });

  it.each([
    ['same sub with different SIN', { sub: '00000000-0000-0000-0000-000000000002', sin: '800000408', mocked: true }],
    ['different sub with same SIN', { sub: '00000000-0000-0000-0000-000000000099', sin: '800000002', mocked: true }],
    ['non-mocked previous session', { sub: '00000000-0000-0000-0000-000000000002', sin: '800000002', mocked: false }],
  ])('clears previous storage when switching stub identity (%s)', async (_label, previous) => {
    const existingSession = mock<Session>({ id: 'original-sid' });
    existingSession.find.mockImplementation(((key: string) => {
      if (key === 'idToken') {
        return Option.some({ sub: previous.sub } as IdToken);
      }

      if (key === 'userInfoToken') {
        return Option.some({ sin: previous.sin, mocked: previous.mocked } as UserinfoToken);
      }

      return Option.none();
    }) as Session['find']);

    const context = new RouterContextProvider();
    context.set(appContext, { appContainer, session: existingSession });
    const { request, url } = createStubLoginRequest();

    await action({ context, params: { lang: 'en' }, request, url, pattern: '/en/stub-login' });

    expect(existingSession.regenerate).toHaveBeenCalledExactlyOnceWith({ preserveOriginalId: false });
    expect(existingSession.save).toHaveBeenCalledOnce();
  });
});
