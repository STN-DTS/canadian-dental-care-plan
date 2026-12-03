// @vitest-environment node

import { RouterContextProvider } from 'react-router';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock, mockFn } from 'vitest-mock-extended';

import type { AppContainerProvider } from '~/.server/app-container-provider';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import type { VerificationCodeService } from '~/.server/domain/services';
import { getProtectedApplicationState, saveProtectedApplicationState } from '~/.server/routes/helpers/protected-application-route-helpers';
import type { ProtectedApplicationState } from '~/.server/routes/helpers/protected-application-route-helpers';
import { getPublicApplicationState, savePublicApplicationState } from '~/.server/routes/helpers/public-application-route-helpers';
import type { PublicApplicationState } from '~/.server/routes/helpers/public-application-route-helpers';
import { getFixedT, getLocale } from '~/.server/utils/locale-utils';
import type { Session } from '~/.server/web/session';
import { action as protectedEmailAction } from '~/routes/protected/application/spokes/email';
import { action as protectedVerifyEmailAction } from '~/routes/protected/application/spokes/verify-email';
import { action as publicEmailAction } from '~/routes/public/application/spokes/email';
import { action as publicVerifyEmailAction } from '~/routes/public/application/spokes/verify-email';

vi.mock(import('~/.server/routes/helpers/protected-application-route-helpers'));
vi.mock(import('~/.server/routes/helpers/public-application-route-helpers'));
vi.mock(import('~/.server/utils/locale-utils'));

function createRouterContext() {
  const verificationCodeService = mock<VerificationCodeService>();
  verificationCodeService.createVerificationCode.mockReturnValue('654321');
  verificationCodeService.sendVerificationCodeEmail.mockResolvedValue();

  const appContainer = mock<AppContainerProvider>();
  appContainer.get.calledWith(TYPES.ServerConfig).mockReturnValue(
    mock<ServerConfig>({
      ENGLISH_LANGUAGE_CODE: 1033,
      FRENCH_LANGUAGE_CODE: 1036,
    }),
  );
  appContainer.get.calledWith(TYPES.VerificationCodeService).mockReturnValue(verificationCodeService);

  const context = new RouterContextProvider();
  context.set(appContext, { appContainer, session: mock<Session>() });

  return { context, verificationCodeService };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getFixedT).mockResolvedValue(mockFn<Awaited<ReturnType<typeof getFixedT>>>().mockReturnValue('test'));
  vi.mocked(getLocale).mockImplementation((url) => (url.pathname.startsWith('/fr') ? 'fr' : 'en'));
});

describe('application email and verify-email spokes', () => {
  it('sends protected renewal verification emails in English when communicationPreferences.hasChanged is false', async () => {
    const { context, verificationCodeService } = createRouterContext();
    vi.mocked(getProtectedApplicationState).mockResolvedValue(
      mock<ProtectedApplicationState>({
        id: 'app-1',
        context: 'renewal',
        typeOfApplication: 'adult',
        email: 'old@example.ca',
        communicationPreferences: { hasChanged: false },
        clientApplication: { communicationPreferences: { preferredLanguage: '1033' } },
      }),
    );

    const formData = new FormData();
    formData.set('email', 'new@example.ca');
    const url = new URL('http://localhost/en/protected/application/app-1/email');
    const request = new Request(url, { method: 'POST', body: formData });

    const response = await protectedEmailAction({ context, params: { id: 'app-1', lang: 'en' }, request, url, pattern: '' });

    expect(response).toBeInstanceOf(Response);
    expect(verificationCodeService.sendVerificationCodeEmail).toHaveBeenCalledExactlyOnceWith({
      email: 'new@example.ca',
      verificationCode: '654321',
      preferredLanguage: 'en',
    });
  });

  it('sends public renewal verification emails in English when communicationPreferences.hasChanged is false', async () => {
    const { context, verificationCodeService } = createRouterContext();
    vi.mocked(getPublicApplicationState).mockResolvedValue(
      mock<PublicApplicationState>({
        id: 'app-2',
        context: 'renewal',
        inputModel: 'simplified',
        typeOfApplication: 'adult',
        email: 'old@example.ca',
        communicationPreferences: { hasChanged: false },
        clientApplication: { communicationPreferences: { preferredLanguage: '1033' } },
      }),
    );

    const formData = new FormData();
    formData.set('email', 'new@example.ca');
    const url = new URL('http://localhost/en/application/app-2/email');
    const request = new Request(url, { method: 'POST', body: formData });

    const response = await publicEmailAction({ context, params: { id: 'app-2', lang: 'en' }, request, url, pattern: '' });

    expect(response).toBeInstanceOf(Response);
    expect(verificationCodeService.sendVerificationCodeEmail).toHaveBeenCalledExactlyOnceWith({
      email: 'new@example.ca',
      verificationCode: '654321',
      preferredLanguage: 'en',
    });
  });

  it('resends protected renewal verification codes when communicationPreferences.hasChanged is false and preserves existing code on send failure', async () => {
    const { context, verificationCodeService } = createRouterContext();
    vi.mocked(getProtectedApplicationState).mockResolvedValue(
      mock<ProtectedApplicationState>({
        id: 'app-1',
        context: 'renewal',
        typeOfApplication: 'adult',
        email: 'user@example.ca',
        verifyEmail: { verificationCode: '111111', verificationAttempts: 0 },
        communicationPreferences: { hasChanged: false },
        clientApplication: { communicationPreferences: { preferredLanguage: '1033' } },
      }),
    );

    const formData = new FormData();
    formData.set('_action', 'request');
    const url = new URL('http://localhost/en/protected/application/app-1/verify-email');
    const request = new Request(url, { method: 'POST', body: formData });

    const result = await protectedVerifyEmailAction({ context, params: { id: 'app-1', lang: 'en' }, request, url, pattern: '' });

    expect(result).toEqual({ status: 'verification-code-sent' });
    expect(verificationCodeService.sendVerificationCodeEmail).toHaveBeenCalledExactlyOnceWith({
      email: 'user@example.ca',
      verificationCode: '654321',
      preferredLanguage: 'en',
    });
    expect(saveProtectedApplicationState).toHaveBeenCalledOnce();

    vi.mocked(saveProtectedApplicationState).mockClear();
    verificationCodeService.sendVerificationCodeEmail.mockRejectedValueOnce(new Error('smtp failed'));

    await expect(
      protectedVerifyEmailAction({
        context,
        params: { id: 'app-1', lang: 'en' },
        request: new Request(url, { method: 'POST', body: formData }),
        url,
        pattern: '',
      }),
    ).rejects.toThrow('smtp failed');
    expect(saveProtectedApplicationState).not.toHaveBeenCalled();
  });

  it('resends public renewal verification codes when communicationPreferences.hasChanged is false', async () => {
    const { context, verificationCodeService } = createRouterContext();
    vi.mocked(getPublicApplicationState).mockResolvedValue(
      mock<PublicApplicationState>({
        id: 'app-2',
        context: 'renewal',
        inputModel: 'simplified',
        typeOfApplication: 'adult',
        email: 'user@example.ca',
        verifyEmail: { verificationCode: '111111', verificationAttempts: 0 },
        communicationPreferences: { hasChanged: false },
        clientApplication: { communicationPreferences: { preferredLanguage: '1033' } },
      }),
    );

    const formData = new FormData();
    formData.set('_action', 'request');
    const url = new URL('http://localhost/en/application/app-2/verify-email');
    const request = new Request(url, { method: 'POST', body: formData });

    const result = await publicVerifyEmailAction({ context, params: { id: 'app-2', lang: 'en' }, request, url, pattern: '' });

    expect(result).toEqual({ status: 'verification-code-sent' });
    expect(verificationCodeService.sendVerificationCodeEmail).toHaveBeenCalledExactlyOnceWith({
      email: 'user@example.ca',
      verificationCode: '654321',
      preferredLanguage: 'en',
    });
    expect(savePublicApplicationState).toHaveBeenCalledOnce();
  });
});
