// @vitest-environment node

import { RouterContextProvider } from 'react-router';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { AppContainerProvider } from '~/.server/app-container-provider';
import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import type { SecurityHandler } from '~/.server/routes/security/security-handler';
import type { Session } from '~/.server/web/session';
import { action } from '~/routes/public/stub-login';

vi.mock(import('~/.server/utils/locale-utils'), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    getFixedT: vi.fn().mockResolvedValue(((key: unknown) => String(key)) as Awaited<ReturnType<typeof actual.getFixedT>>),
  };
});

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

    const formData = new FormData();
    formData.set('sin', '800 000 002');
    formData.set('destinationRouteId', 'protected/application/index');
    formData.set('sid', '00000000-0000-0000-0000-000000000001');
    formData.set('sub', '00000000-0000-0000-0000-000000000002');

    const url = new URL('https://example.test/en/stub-login');
    const request = new Request(url, { method: 'POST', body: formData });

    const response = await action({ context, params: { lang: 'en' }, request, url, pattern: '/en/stub-login' });

    expect(securityHandler.validateFeatureEnabled).toHaveBeenCalledExactlyOnceWith('stub-login');
    expect(order).toEqual(['regenerate', 'set:idToken', 'set:userInfoToken', 'save']);
    expect(response).toBeInstanceOf(Response);
    expect((response as Response).status).toBe(302);
    expect((response as Response).headers.get('X-Remix-Reload-Document')).toBe('true');
    expect((response as Response).headers.get('Location')).toBe('/en/protected/application');
  });
});
