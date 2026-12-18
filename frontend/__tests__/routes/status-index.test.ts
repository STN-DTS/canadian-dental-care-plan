// @vitest-environment node

import { RouterContextProvider } from 'react-router';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock, mockFn } from 'vitest-mock-extended';

import type { AppContainerProvider } from '~/.server/app-container-provider';
import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import type { SecurityHandler } from '~/.server/routes/security';
import { getFixedT } from '~/.server/utils/locale-utils';
import type { Session } from '~/.server/web/session';
import { action } from '~/routes/public/status/index';

vi.mock(import('~/.server/utils/locale-utils'));

function createHarness(lang: 'en' | 'fr' = 'en') {
  const securityHandler = mock<SecurityHandler>();
  const appContainer = mock<AppContainerProvider>();
  appContainer.get.calledWith(TYPES.SecurityHandler).mockReturnValue(securityHandler);

  const context = new RouterContextProvider();
  context.set(appContext, { appContainer, session: mock<Session>() });

  const url = new URL(lang === 'fr' ? 'https://example.test/fr/etat' : 'https://example.test/en/status');
  return { context, securityHandler, url, params: { lang } };
}

describe('public/status/index action', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getFixedT).mockResolvedValue(mockFn<Awaited<ReturnType<typeof getFixedT>>>().mockReturnValue('Selection required'));
  });

  it.each([
    { lang: 'en' as const, selection: 'Myself', expectedLocation: '/en/status/myself' },
    { lang: 'en' as const, selection: 'Child', expectedLocation: '/en/status/child' },
    { lang: 'fr' as const, selection: 'Myself', expectedLocation: '/fr/etat/moi-meme' },
    { lang: 'fr' as const, selection: 'Child', expectedLocation: '/fr/etat/enfant' },
  ])('redirects $lang "$selection" submissions without running hCaptcha validation', async ({ lang, selection, expectedLocation }) => {
    const { context, securityHandler, url, params } = createHarness(lang);
    const formData = new FormData();
    formData.set('statusCheckFor', selection);
    const request = new Request(url, { method: 'POST', body: formData });

    const response = await action({ context, params, request, url, pattern: '' });

    expect(securityHandler.validateFeatureEnabled).toHaveBeenCalledExactlyOnceWith('status');
    expect(securityHandler.validateHCaptchaResponse).not.toHaveBeenCalled();
    expect(response).toBeInstanceOf(Response);
    expect((response as Response).status).toBe(302);
    expect((response as Response).headers.get('Location')).toBe(expectedLocation);
  });

  it('returns validation errors without calling hCaptcha when no selection is submitted', async () => {
    const { context, securityHandler, url, params } = createHarness('en');
    const request = new Request(url, { method: 'POST', body: new FormData() });

    const result = await action({ context, params, request, url, pattern: '' });

    expect(securityHandler.validateFeatureEnabled).toHaveBeenCalledExactlyOnceWith('status');
    expect(securityHandler.validateHCaptchaResponse).not.toHaveBeenCalled();
    expect(result).toEqual({
      errors: {
        checkFor: 'Selection required',
      },
    });
  });
});
