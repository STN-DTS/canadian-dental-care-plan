// @vitest-environment node

import { RouterContextProvider } from 'react-router';

import { Option } from 'effect';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { MockProxy } from 'vitest-mock-extended';

import type { AppContainerProvider } from '~/.server/app-container-provider';
import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import { applicantContext } from '~/.server/context/applicant-context';
import type { AppealUploadEligibilityDto, ApplicantDto } from '~/.server/domain/dtos';
import type { AppealUploadEligibilityService } from '~/.server/domain/services';
import { getSessionStorage } from '~/.server/routes/data/session-storage';
import { AppealUploadEligibilityStorageKey } from '~/.server/routes/data/session-storage-keys';
import type { SessionStorages } from '~/.server/routes/data/session-storage-registry';
import type { Session } from '~/.server/web/session';
import { handle, middleware } from '~/routes/protected/documents/upload/upload-layout';

vi.mock(import('~/.server/routes/data/session-storage'));

describe('appealUploadEligibilityMiddleware', () => {
  const appealUploadEligibilityMiddleware = middleware[0];
  const session = mock<Session>({ id: 'session-1' });
  const appContainer = mock<AppContainerProvider>();
  const appealUploadEligibilityService = mock<AppealUploadEligibilityService>();
  const applicant = { clientNumber: '12345678901' } as ApplicantDto;
  const eligibleDto: AppealUploadEligibilityDto = {
    clientId: 'client-1',
    clientNumber: '12345678901',
    canUploadAppealDocuments: true,
  };

  let appealUploadEligibilityStorage: MockProxy<SessionStorages['appealUploadEligibility']>;

  beforeEach(() => {
    vi.clearAllMocks();
    appealUploadEligibilityStorage = mock<SessionStorages['appealUploadEligibility']>();
    appealUploadEligibilityStorage.set.mockResolvedValue();
    vi.mocked(getSessionStorage).mockReturnValue(mock<SessionStorages>({ appealUploadEligibility: appealUploadEligibilityStorage }));
    appContainer.get.calledWith(TYPES.AppealUploadEligibilityService).mockReturnValue(appealUploadEligibilityService);
  });

  function createMiddlewareArgs() {
    const context = new RouterContextProvider();
    const url = new URL('https://localhost:3000/en/protected/documents/upload');
    context.set(appContext, { appContainer, session });
    context.set(applicantContext, applicant);

    return {
      context,
      params: { lang: 'en' },
      request: new Request(url),
      url,
      pattern: '/:lang/protected/documents/upload',
    };
  }

  const expectedKey = new AppealUploadEligibilityStorageKey({ clientNumber: '12345678901' });

  it('reuses cached session eligibility without calling AppealUploadEligibilityService', async () => {
    appealUploadEligibilityStorage.find.mockResolvedValue(Option.some(eligibleDto));
    const next = vi.fn(async () => await Promise.resolve(new Response(null, { status: 204 })));

    await expect(appealUploadEligibilityMiddleware!(createMiddlewareArgs(), next)).resolves.toBeUndefined();

    expect(appealUploadEligibilityStorage.find).toHaveBeenCalledExactlyOnceWith(expectedKey);
    expect(appealUploadEligibilityService.findAppealUploadEligibility).not.toHaveBeenCalled();
    expect(appealUploadEligibilityStorage.set).not.toHaveBeenCalled();
  });

  it('fetches and caches appeal upload eligibility in session storage under the hashed client number on a miss', async () => {
    appealUploadEligibilityStorage.find.mockResolvedValue(Option.none());
    appealUploadEligibilityService.findAppealUploadEligibility.mockResolvedValue(Option.some(eligibleDto));
    const next = vi.fn(async () => await Promise.resolve(new Response(null, { status: 204 })));

    await expect(appealUploadEligibilityMiddleware!(createMiddlewareArgs(), next)).resolves.toBeUndefined();

    expect(appealUploadEligibilityStorage.find).toHaveBeenCalledExactlyOnceWith(expectedKey);
    expect(appealUploadEligibilityService.findAppealUploadEligibility).toHaveBeenCalledExactlyOnceWith('12345678901');
    expect(appealUploadEligibilityStorage.set).toHaveBeenCalledExactlyOnceWith(expectedKey, eligibleDto);
  });

  it('caches negative lookups as null and redirects cached ineligible sessions without refetching', async () => {
    appealUploadEligibilityStorage.find.mockResolvedValueOnce(Option.none()).mockResolvedValueOnce(Option.some(null));
    appealUploadEligibilityService.findAppealUploadEligibility.mockResolvedValue(Option.none());
    const next = vi.fn(async () => await Promise.resolve(new Response(null, { status: 204 })));

    await expect(appealUploadEligibilityMiddleware!(createMiddlewareArgs(), next)).rejects.toMatchObject({
      status: 302,
      headers: expect.any(Headers),
    });
    expect(appealUploadEligibilityStorage.set).toHaveBeenCalledExactlyOnceWith(expectedKey, null);

    await expect(appealUploadEligibilityMiddleware!(createMiddlewareArgs(), next)).rejects.toMatchObject({
      status: 302,
    });
    expect(appealUploadEligibilityService.findAppealUploadEligibility).toHaveBeenCalledOnce();
    expect(next).not.toHaveBeenCalled();
  });
});

describe('upload-layout route handle', () => {
  it('sanitizes dynamic upload UUID segments for Adobe Analytics pageview grouping', () => {
    const uploadUrl = handle.transformAdobeAnalyticsUrl('https://example.test/en/protected/documents/upload/550e8400-e29b-41d4-a716-446655440000');
    const submittedUrl = handle.transformAdobeAnalyticsUrl('https://example.test/fr/protege/documents/televerser/550e8400-e29b-41d4-a716-446655440000/soumis');

    expect(uploadUrl.pathname).toBe('/en/protected/documents/upload/:id:');
    expect(submittedUrl.pathname).toBe('/fr/protege/documents/televerser/:id:/soumis');
  });
});
