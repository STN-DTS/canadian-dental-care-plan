// @vitest-environment node

import { RouterContextProvider, data } from 'react-router';

import { Redacted } from 'effect';
import { Headers, Response } from 'undici';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock, mockFn } from 'vitest-mock-extended';

import type { AuditService } from '~/.server/audit/audit-service';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import type { AppContext } from '~/.server/context/app-context';
import { sessionStoragesContext } from '~/.server/context/session-storages-context';
import type { BenefitApplicationDto, BenefitRenewalDto } from '~/.server/domain/dtos';
import type { BenefitApplicationRequestEntity, BenefitRenewalRequestEntity } from '~/.server/domain/entities';
import type { BenefitApplicationDtoMapper, BenefitRenewalDtoMapper } from '~/.server/domain/mappers';
import { DefaultBenefitApplicationRepository } from '~/.server/domain/repositories/benefit-application-repository';
import { DefaultBenefitRenewalRepository } from '~/.server/domain/repositories/benefit-renewal-repository';
import { DefaultBenefitApplicationService } from '~/.server/domain/services/benefit-application-service';
import { DefaultBenefitRenewalService } from '~/.server/domain/services/benefit-renewal-service';
import { DefaultHttpClient } from '~/.server/http/http-client';
import type { FetchFn } from '~/.server/http/http-client';
import type { InstrumentationService } from '~/.server/observability';
import type { SessionStorages } from '~/.server/routes/data/session-storage-registry';
import { loadProtectedApplicationIntakeAdultStateForReview } from '~/.server/routes/helpers/protected-application-intake-adult-route-helpers';
import { loadProtectedApplicationIntakeChildStateForReview } from '~/.server/routes/helpers/protected-application-intake-child-route-helpers';
import { loadProtectedApplicationIntakeFamilyStateForReview } from '~/.server/routes/helpers/protected-application-intake-family-route-helpers';
import { loadProtectedApplicationRenewalAdultStateForReview } from '~/.server/routes/helpers/protected-application-renewal-adult-route-helpers';
import { loadProtectedApplicationRenewalChildStateForReview } from '~/.server/routes/helpers/protected-application-renewal-child-route-helpers';
import { loadProtectedApplicationRenewalFamilyStateForReview } from '~/.server/routes/helpers/protected-application-renewal-family-route-helpers';
import { saveProtectedApplicationState } from '~/.server/routes/helpers/protected-application-route-helpers';
import { loadPublicApplicationIntakeAdultStateForReview } from '~/.server/routes/helpers/public-application-intake-adult-route-helpers';
import { loadPublicApplicationIntakeChildStateForReview } from '~/.server/routes/helpers/public-application-intake-child-route-helpers';
import { loadPublicApplicationIntakeFamilyStateForReview } from '~/.server/routes/helpers/public-application-intake-family-route-helpers';
import { loadPublicApplicationRenewalAdultStateForReview } from '~/.server/routes/helpers/public-application-renewal-adult-route-helpers';
import { loadPublicApplicationRenewalChildStateForReview } from '~/.server/routes/helpers/public-application-renewal-child-route-helpers';
import { loadPublicApplicationRenewalFamilyStateForReview } from '~/.server/routes/helpers/public-application-renewal-family-route-helpers';
import type { BenefitApplicationStateMapper } from '~/.server/routes/mappers/benefit-application-state-mapper';
import type { BenefitRenewalStateMapper } from '~/.server/routes/mappers/benefit-renewal-state-mapper';
import type { SecurityHandler } from '~/.server/routes/security/security-handler';
import { getFixedT } from '~/.server/utils/locale-utils';
import type { Session } from '~/.server/web/session';
import { HttpStatusCodes } from '~/constants/http-status-codes';
import { ErrorCodes } from '~/errors/error-codes';
import { action as protectedIntakeAdult } from '~/routes/protected/application/intake-adult/submit';
import { action as protectedIntakeChildren } from '~/routes/protected/application/intake-children/submit';
import { action as protectedIntakeFamily } from '~/routes/protected/application/intake-family/submit';
import { action as protectedRenewalAdult } from '~/routes/protected/application/renewal-adult/submit';
import { action as protectedRenewalChildren } from '~/routes/protected/application/renewal-children/submit';
import { action as protectedRenewalFamily } from '~/routes/protected/application/renewal-family/submit';
import { action as publicIntakeAdult } from '~/routes/public/application/intake-adult/submit';
import { action as publicIntakeChildren } from '~/routes/public/application/intake-children/submit';
import { action as publicIntakeFamily } from '~/routes/public/application/intake-family/submit';
import { action as publicRenewalAdult } from '~/routes/public/application/renewal-adult/submit';
import { action as publicRenewalChildren } from '~/routes/public/application/renewal-children/submit';
import { action as publicRenewalFamily } from '~/routes/public/application/renewal-family/submit';

vi.mock(import('~/.server/logging'), async () => ({
  ...(await import('~/.server/logging/__mocks__/index')),
  ...(await import('~/.server/logging/mask-application-confirmation-code')),
}));
vi.mock(import('~/.server/routes/helpers/protected-application-intake-adult-route-helpers'));
vi.mock(import('~/.server/routes/helpers/protected-application-intake-child-route-helpers'));
vi.mock(import('~/.server/routes/helpers/protected-application-intake-family-route-helpers'));
vi.mock(import('~/.server/routes/helpers/protected-application-renewal-adult-route-helpers'));
vi.mock(import('~/.server/routes/helpers/protected-application-renewal-child-route-helpers'));
vi.mock(import('~/.server/routes/helpers/protected-application-renewal-family-route-helpers'));
vi.mock(import('~/.server/routes/helpers/protected-application-route-helpers'));
vi.mock(import('~/.server/routes/helpers/public-application-intake-adult-route-helpers'));
vi.mock(import('~/.server/routes/helpers/public-application-intake-child-route-helpers'));
vi.mock(import('~/.server/routes/helpers/public-application-intake-family-route-helpers'));
vi.mock(import('~/.server/routes/helpers/public-application-renewal-adult-route-helpers'));
vi.mock(import('~/.server/routes/helpers/public-application-renewal-child-route-helpers'));
vi.mock(import('~/.server/routes/helpers/public-application-renewal-family-route-helpers'));
vi.mock(import('~/.server/routes/helpers/public-application-route-helpers'));
vi.mock(import('~/.server/utils/locale-utils'));

const applicationId = 'c48267e0-f11c-4624-bba2-3501b2c33aa1';
const anotherApplicationId = '8264181c-e8ec-4d60-a57c-815af94394f2';
const serverConfig = {
  INTEROP_API_BASE_URI: 'https://api.example.test',
  INTEROP_API_SUBSCRIPTION_KEY: Redacted.make('test-key'),
  INTEROP_BENEFIT_APPLICATION_PATHNAME: '/applications',
  INTEROP_BENEFIT_RENEWAL_PATHNAME: '/applications',
  INTEROP_API_MAX_RETRIES: 3,
  INTEROP_API_BACKOFF_MS: 0,
};

const benefitRequest = {
  BenefitApplication: {
    Applicant: {
      ApplicantDetail: {
        TermsAndConditionsIndicator: true,
        PrivacyStatementIndicator: true,
        SharingConsentIndicator: true,
        EligibilityAttestationIndicator: true,
        AccuracyConfirmationIndicator: true,
      },
      BenefitApplicationDetail: [],
      ClientIdentification: [],
      PersonBirthDate: { date: '2000-01-01' },
      PersonContactInformation: [],
      PersonLanguage: [],
      PersonMaritalStatus: { StatusCode: { ReferenceDataID: 'test' } },
      PersonName: [],
      PersonSINIdentification: { IdentificationID: 'test' },
      RelatedPerson: [],
      MailingSameAsHomeIndicator: true,
      PreferredMethodCommunicationCode: { ReferenceDataID: 'test' },
      PreferredMethodCommunicationGCCode: { ReferenceDataID: 'test' },
    },
    BenefitApplicationCategoryCode: { ReferenceDataID: 'test', ReferenceDataName: 'New' },
    BenefitApplicationChannelCode: { ReferenceDataID: 'test' },
    BenefitApplicationYear: { BenefitApplicationYearIdentification: [] },
  },
} as const satisfies BenefitApplicationRequestEntity & BenefitRenewalRequestEntity;

function setReviewState(id: string) {
  vi.mocked(loadPublicApplicationIntakeAdultStateForReview).mockResolvedValue(mock<Awaited<ReturnType<typeof loadPublicApplicationIntakeAdultStateForReview>>>({ id, context: 'intake' }));
  vi.mocked(loadPublicApplicationIntakeChildStateForReview).mockResolvedValue(mock<Awaited<ReturnType<typeof loadPublicApplicationIntakeChildStateForReview>>>({ id, context: 'intake' }));
  vi.mocked(loadPublicApplicationIntakeFamilyStateForReview).mockResolvedValue(mock<Awaited<ReturnType<typeof loadPublicApplicationIntakeFamilyStateForReview>>>({ id, context: 'intake' }));
  vi.mocked(loadPublicApplicationRenewalAdultStateForReview).mockResolvedValue(mock<Awaited<ReturnType<typeof loadPublicApplicationRenewalAdultStateForReview>>>({ id, context: 'renewal' }));
  vi.mocked(loadPublicApplicationRenewalChildStateForReview).mockResolvedValue(mock<Awaited<ReturnType<typeof loadPublicApplicationRenewalChildStateForReview>>>({ id, context: 'renewal' }));
  vi.mocked(loadPublicApplicationRenewalFamilyStateForReview).mockResolvedValue(mock<Awaited<ReturnType<typeof loadPublicApplicationRenewalFamilyStateForReview>>>({ id, context: 'renewal' }));
  vi.mocked(loadProtectedApplicationIntakeAdultStateForReview).mockResolvedValue(mock<Awaited<ReturnType<typeof loadProtectedApplicationIntakeAdultStateForReview>>>({ id, context: 'intake' }));
  vi.mocked(loadProtectedApplicationIntakeChildStateForReview).mockResolvedValue(mock<Awaited<ReturnType<typeof loadProtectedApplicationIntakeChildStateForReview>>>({ id, context: 'intake' }));
  vi.mocked(loadProtectedApplicationIntakeFamilyStateForReview).mockResolvedValue(mock<Awaited<ReturnType<typeof loadProtectedApplicationIntakeFamilyStateForReview>>>({ id, context: 'intake' }));
  vi.mocked(loadProtectedApplicationRenewalAdultStateForReview).mockResolvedValue(mock<Awaited<ReturnType<typeof loadProtectedApplicationRenewalAdultStateForReview>>>({ id, context: 'renewal' }));
  vi.mocked(loadProtectedApplicationRenewalChildStateForReview).mockResolvedValue(mock<Awaited<ReturnType<typeof loadProtectedApplicationRenewalChildStateForReview>>>({ id, context: 'renewal' }));
  vi.mocked(loadProtectedApplicationRenewalFamilyStateForReview).mockResolvedValue(mock<Awaited<ReturnType<typeof loadProtectedApplicationRenewalFamilyStateForReview>>>({ id, context: 'renewal' }));
}

const cases = [
  { name: 'public adult intake', action: publicIntakeAdult, channel: 'public', context: 'intake' },
  { name: 'public children intake', action: publicIntakeChildren, channel: 'public', context: 'intake' },
  { name: 'public family intake', action: publicIntakeFamily, channel: 'public', context: 'intake' },
  { name: 'public adult renewal', action: publicRenewalAdult, channel: 'public', context: 'renewal' },
  { name: 'public children renewal', action: publicRenewalChildren, channel: 'public', context: 'renewal' },
  { name: 'public family renewal', action: publicRenewalFamily, channel: 'public', context: 'renewal' },
  { name: 'protected adult intake', action: protectedIntakeAdult, channel: 'protected', context: 'intake' },
  { name: 'protected children intake', action: protectedIntakeChildren, channel: 'protected', context: 'intake' },
  { name: 'protected family intake', action: protectedIntakeFamily, channel: 'protected', context: 'intake' },
  { name: 'protected adult renewal', action: protectedRenewalAdult, channel: 'protected', context: 'renewal' },
  { name: 'protected children renewal', action: protectedRenewalChildren, channel: 'protected', context: 'renewal' },
  { name: 'protected family renewal', action: protectedRenewalFamily, channel: 'protected', context: 'renewal' },
] as const;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getFixedT).mockResolvedValue(mockFn<Awaited<ReturnType<typeof getFixedT>>>().mockReturnValue('test'));
});

function createSubmissionHarness(channel: 'public' | 'protected', fetchFn: FetchFn) {
  const httpClient = new DefaultHttpClient(mock<InstrumentationService>());
  vi.spyOn(httpClient, 'getFetchFn').mockReturnValue(fetchFn);

  const applicationStateMapper = mock<BenefitApplicationStateMapper>();
  applicationStateMapper.mapApplicationAdultStateToBenefitApplicationDto.mockImplementation((state) => mock<BenefitApplicationDto>({ applicationId: state.id, applicationChannelCode: channel }));
  applicationStateMapper.mapApplicationChildrenStateToBenefitApplicationDto.mockImplementation((state) => mock<BenefitApplicationDto>({ applicationId: state.id, applicationChannelCode: channel }));
  applicationStateMapper.mapApplicationFamilyStateToBenefitApplicationDto.mockImplementation((state) => mock<BenefitApplicationDto>({ applicationId: state.id, applicationChannelCode: channel }));
  const renewalStateMapper = mock<BenefitRenewalStateMapper>();
  renewalStateMapper.mapBenefitRenewalAdultStateToBenefitRenewalDto.mockImplementation((state) => mock<BenefitRenewalDto>({ applicationId: state.id, applicationChannelCode: channel }));
  renewalStateMapper.mapBenefitRenewalChildStateToBenefitRenewalDto.mockImplementation((state) => mock<BenefitRenewalDto>({ applicationId: state.id, applicationChannelCode: channel }));
  renewalStateMapper.mapBenefitRenewalFamilyStateToBenefitRenewalDto.mockImplementation((state) => mock<BenefitRenewalDto>({ applicationId: state.id, applicationChannelCode: channel }));

  const applicationDtoMapper = mock<BenefitApplicationDtoMapper>();
  applicationDtoMapper.mapBenefitApplicationDtoToBenefitApplicationRequestEntity.mockReturnValue(benefitRequest);
  applicationDtoMapper.mapBenefitApplicationResponseEntityToApplicationCode.mockReturnValue('confirmation');
  const renewalDtoMapper = mock<BenefitRenewalDtoMapper>();
  renewalDtoMapper.mapBenefitRenewalDtoToBenefitRenewalRequestEntity.mockReturnValue(benefitRequest);
  renewalDtoMapper.mapBenefitRenewalResponseEntityToApplicationCode.mockReturnValue('confirmation');

  const applicationService = new DefaultBenefitApplicationService(applicationDtoMapper, new DefaultBenefitApplicationRepository(serverConfig, httpClient), mock<AuditService>(), mock<ServerConfig>());
  const renewalService = new DefaultBenefitRenewalService(renewalDtoMapper, new DefaultBenefitRenewalRepository(serverConfig, httpClient), mock<AuditService>(), mock<ServerConfig>());
  const securityHandler = mock<SecurityHandler>();
  securityHandler.validateHCaptchaResponse.mockResolvedValue(undefined);
  const session = mock<Session>({ id: 'different-session-id' });
  const appContainer = mock<AppContext['appContainer']>();
  appContainer.get.calledWith(TYPES.SecurityHandler).mockReturnValue(securityHandler);
  appContainer.get.calledWith(TYPES.BenefitApplicationStateMapper).mockReturnValue(applicationStateMapper);
  appContainer.get.calledWith(TYPES.BenefitRenewalStateMapper).mockReturnValue(renewalStateMapper);
  appContainer.get.calledWith(TYPES.BenefitApplicationService).mockReturnValue(applicationService);
  appContainer.get.calledWith(TYPES.BenefitRenewalService).mockReturnValue(renewalService);
  const applicantStorage = mock<SessionStorages['applicant']>();
  applicantStorage.delete.mockResolvedValue();
  const clientApplicationStorage = mock<SessionStorages['clientApplication']>();
  clientApplicationStorage.delete.mockResolvedValue();
  const clientEligibilityStorage = mock<SessionStorages['clientEligibility']>();
  clientEligibilityStorage.clear.mockResolvedValue();
  const sessionStorages = mock<SessionStorages>({
    applicant: applicantStorage,
    clientApplication: clientApplicationStorage,
    clientEligibility: clientEligibilityStorage,
  });
  const context = new RouterContextProvider();
  context.set(appContext, { appContainer, session });
  context.set(sessionStoragesContext, sessionStorages);

  const formData = new FormData();
  formData.set('acknowledgeInfo', 'yes');
  formData.set('acknowledgeCriteria', 'yes');
  formData.set('acknowledgeFalseInfo', 'yes');

  const createActionArgs = (id: string) => {
    const url = new URL(`https://example.test/en/application/${id}/submit`);
    const request = mock<Request>({ formData: async () => await Promise.resolve(formData) });
    return { context, params: { id, lang: 'en' }, request, url, pattern: '/:lang/application/:id/submit' };
  };

  return { applicantStorage, clientApplicationStorage, clientEligibilityStorage, createActionArgs, sessionStorages };
}

describe.each(cases)('$name', ({ action, channel, context: applicationContext }) => {
  it('reuses the flow key after an ambiguous failure and sends a different key for another flow', async () => {
    setReviewState(applicationId);
    const error = new TypeError('fetch failed');
    const fetchFn = vi
      .fn<FetchFn>()
      .mockRejectedValueOnce(error)
      .mockImplementation(async () => await Promise.resolve(new Response('{}')));
    const { createActionArgs } = createSubmissionHarness(channel, fetchFn);
    const expectedErrorCode = applicationContext === 'intake' ? ErrorCodes.API_BENEFIT_APPLICATION_CREATE_FAILED : ErrorCodes.API_BENEFIT_RENEWAL_CREATE_FAILED;

    const failedResult = await action(createActionArgs(applicationId));
    expect(failedResult).toEqual(
      data(
        {
          appError: {
            name: 'AppError',
            errorCode: expectedErrorCode,
            correlationId: '',
          },
        },
        { status: HttpStatusCodes.INTERNAL_SERVER_ERROR },
      ),
    );
    expect(fetchFn).toHaveBeenCalledOnce();
    const retryResult = await action(createActionArgs(applicationId));
    setReviewState(anotherApplicationId);
    const newFlowResult = await action(createActionArgs(anotherApplicationId));

    expect(retryResult).toMatchObject({ status: 302 });
    expect(newFlowResult).toMatchObject({ status: 302 });
    expect(fetchFn.mock.calls.map(([, init]) => new Headers(init?.headers).get('Idempotency-Key'))).toEqual([applicationId, applicationId, anotherApplicationId]);
  });

  it('returns an inline ActionAppError instead of throwing when Interop returns 502', async () => {
    setReviewState(applicationId);
    const fetchFn = vi.fn<FetchFn>().mockResolvedValue(new Response('Bad Gateway', { status: HttpStatusCodes.BAD_GATEWAY }));
    const { createActionArgs, sessionStorages } = createSubmissionHarness(channel, fetchFn);

    const expectedErrorCode = applicationContext === 'intake' ? ErrorCodes.API_BENEFIT_APPLICATION_CREATE_FAILED : ErrorCodes.API_BENEFIT_RENEWAL_CREATE_FAILED;

    const result = await action(createActionArgs(applicationId));

    expect(result).toEqual(
      data(
        {
          appError: {
            name: 'AppError',
            errorCode: expectedErrorCode,
            correlationId: '',
          },
        },
        { status: HttpStatusCodes.INTERNAL_SERVER_ERROR },
      ),
    );
    expect(sessionStorages.clientApplication.delete).not.toHaveBeenCalled();
    expect(sessionStorages.clientEligibility.clear).not.toHaveBeenCalled();
    expect(sessionStorages.applicant.delete).not.toHaveBeenCalled();
  });
});

describe.each(cases.filter((entry) => entry.channel === 'protected'))('$name session cache invalidation', ({ action, channel, context: applicationContext }) => {
  it('saves submission state before invalidating cached session profile state', async () => {
    setReviewState(applicationId);
    const fetchFn = vi.fn<FetchFn>().mockResolvedValue(new Response('{}'));
    const { applicantStorage, clientApplicationStorage, clientEligibilityStorage, createActionArgs } = createSubmissionHarness(channel, fetchFn);
    const expectedApplicantDeleteCalls = applicationContext === 'intake' ? 1 : 0;
    const events: string[] = [];

    vi.mocked(saveProtectedApplicationState).mockImplementation(async () => {
      events.push('save:start');
      await Promise.resolve();
      events.push('save:end');
      return {} as Awaited<ReturnType<typeof saveProtectedApplicationState>>;
    });
    applicantStorage.delete.mockImplementation(async () => {
      events.push('delete:applicant');
      await Promise.resolve();
    });
    clientApplicationStorage.delete.mockImplementation(async () => {
      events.push('delete:clientApplication');
      await Promise.resolve();
    });
    clientEligibilityStorage.clear.mockImplementation(async () => {
      events.push('clear:clientEligibility');
      await Promise.resolve();
    });

    const result = await action(createActionArgs(applicationId));

    expect(result).toMatchObject({ status: 302 });
    expect(events.slice(0, 2)).toEqual(['save:start', 'save:end']);
    expect(clientApplicationStorage.delete).toHaveBeenCalledOnce();
    expect(clientEligibilityStorage.clear).toHaveBeenCalledOnce();
    expect(applicantStorage.delete).toHaveBeenCalledTimes(expectedApplicantDeleteCalls);
  });
});
