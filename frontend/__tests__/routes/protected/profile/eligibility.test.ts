// @vitest-environment node

import { RouterContextProvider } from 'react-router';

import { Option } from 'effect';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock, mockFn } from 'vitest-mock-extended';
import type { MockProxy } from 'vitest-mock-extended';

import type { AppContainerProvider } from '~/.server/app-container-provider';
import type { AuditService } from '~/.server/audit/audit-service';
import type { ClientConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import { clientApplicationContext } from '~/.server/context/client-application-context';
import type { ClientApplicationDto, ClientEligibilityDto } from '~/.server/domain/dtos';
import type { ClientEligibilityService, CoverageService } from '~/.server/domain/services';
import { getSessionStorage } from '~/.server/routes/data/session-storage';
import { ClientEligibilityStorageKey } from '~/.server/routes/data/session-storage-keys';
import type { SessionStorages } from '~/.server/routes/data/session-storage-registry';
import { isWithinRenewalPeriod } from '~/.server/routes/helpers/protected-application-route-helpers';
import { getFixedT } from '~/.server/utils/locale-utils';
import type { Session } from '~/.server/web/session';
import { loader } from '~/routes/protected/profile/eligibility';

vi.mock(import('~/.server/routes/data/session-storage'));
vi.mock(import('~/.server/routes/helpers/protected-application-route-helpers'));
vi.mock(import('~/.server/utils/locale-utils'));

describe('protected profile eligibility loader', () => {
  const session = mock<Session>({ id: 'session-1' });
  const appContainer = mock<AppContainerProvider>();
  const clientEligibilityService = mock<ClientEligibilityService>();
  const auditService = mock<AuditService>();
  const coverageService = mock<CoverageService>();
  const clientApplication = mock<ClientApplicationDto>({
    applicantInformation: {
      clientId: 'client-1',
      clientNumber: '11111111111',
      firstName: 'Jane',
      lastName: 'Doe',
    },
    children: [
      {
        information: {
          clientId: 'child-1',
          clientNumber: '22222222222',
          firstName: 'Junior',
          lastName: 'Doe',
        },
      },
    ],
  });
  const eligibilities: ReadonlyArray<ClientEligibilityDto> = [
    {
      clientId: 'client-1',
      clientNumber: '11111111111',
      firstName: 'Jane',
      lastName: 'Doe',
      earnings: [],
      eligibilityStatusCode: 'ELIGIBLE',
    },
    {
      clientId: 'child-1',
      clientNumber: '22222222222',
      firstName: 'Junior',
      lastName: 'Doe',
      earnings: [],
      eligibilityStatusCode: 'ELIGIBLE',
    },
  ];

  let clientEligibilityStorage: MockProxy<SessionStorages['clientEligibility']>;

  beforeEach(() => {
    vi.clearAllMocks();
    clientEligibilityStorage = mock<SessionStorages['clientEligibility']>();
    clientEligibilityStorage.set.mockResolvedValue();
    vi.mocked(getSessionStorage).mockReturnValue(mock<SessionStorages>({ clientEligibility: clientEligibilityStorage }));
    vi.mocked(getFixedT).mockResolvedValue(mockFn<Awaited<ReturnType<typeof getFixedT>>>().mockReturnValue('Title'));
    vi.mocked(isWithinRenewalPeriod).mockReturnValue(false);
    coverageService.getCurrentCoverage.mockReturnValue({
      startDate: '2026-07-01',
      endDate: '2027-06-30',
      startYear: 2026,
      endYear: 2027,
      taxationYear: 2025,
    });
    appContainer.get.calledWith(TYPES.ClientEligibilityService).mockReturnValue(clientEligibilityService);
    appContainer.get.calledWith(TYPES.AuditService).mockReturnValue(auditService);
    appContainer.get.calledWith(TYPES.CoverageService).mockReturnValue(coverageService);
    appContainer.get.calledWith(TYPES.ClientConfig).mockReturnValue(mock<ClientConfig>({ SCCH_BASE_URI: 'https://scch.example.test' }));
  });

  function createLoaderArgs() {
    const context = new RouterContextProvider();
    const url = new URL('https://localhost:3000/en/protected/profile/eligibility');
    context.set(appContext, { appContainer, session });
    context.set(clientApplicationContext, clientApplication);

    return {
      context,
      params: { lang: 'en' },
      request: new Request(url),
      url,
      pattern: '/:lang/protected/profile/eligibility',
    };
  }

  it('reuses cached session eligibility for the client number set without calling ClientEligibilityService', async () => {
    const expectedKey = new ClientEligibilityStorageKey({ clientNumbers: ['11111111111', '22222222222'] });
    clientEligibilityStorage.find.mockResolvedValue(Option.some(eligibilities));

    const result = await loader(createLoaderArgs());

    expect(clientEligibilityStorage.find).toHaveBeenCalledExactlyOnceWith(expectedKey);
    expect(clientEligibilityService.listClientEligibilitiesByClientNumbers).not.toHaveBeenCalled();
    expect(clientEligibilityStorage.set).not.toHaveBeenCalled();
    expect(result.applicants).toHaveLength(2);
    expect(result.applicants[0]?.eligibilityStatusCode).toBe('ELIGIBLE');
    expect(result.applicants[1]?.eligibilityStatusCode).toBe('ELIGIBLE');
  });

  it('fetches and caches the eligibility list under the client number set on a miss', async () => {
    const expectedKey = new ClientEligibilityStorageKey({ clientNumbers: ['11111111111', '22222222222'] });
    clientEligibilityStorage.find.mockResolvedValue(Option.none());
    clientEligibilityService.listClientEligibilitiesByClientNumbers.mockResolvedValue(new Map(eligibilities.map((dto) => [dto.clientNumber, dto])));

    const result = await loader(createLoaderArgs());

    expect(clientEligibilityService.listClientEligibilitiesByClientNumbers).toHaveBeenCalledExactlyOnceWith(['11111111111', '22222222222']);
    expect(clientEligibilityStorage.set).toHaveBeenCalledExactlyOnceWith(expectedKey, eligibilities);
    expect(result.applicants).toHaveLength(2);
    expect(result.applicants[1]?.eligibilityStatusCode).toBe('ELIGIBLE');
  });

  it('uses a distinct cache key when querying a single client without children', async () => {
    const singleClientApplication = mock<ClientApplicationDto>({
      applicantInformation: clientApplication.applicantInformation,
      children: [],
    });
    const expectedKey = new ClientEligibilityStorageKey({ clientNumbers: '11111111111' });
    const [primaryDto] = eligibilities;
    clientEligibilityStorage.find.mockResolvedValue(Option.some([primaryDto!]));

    const args = createLoaderArgs();
    args.context.set(clientApplicationContext, singleClientApplication);

    const result = await loader(args);

    expect(clientEligibilityStorage.find).toHaveBeenCalledExactlyOnceWith(expectedKey);
    expect(clientEligibilityService.listClientEligibilitiesByClientNumbers).not.toHaveBeenCalled();
    expect(result.applicants).toHaveLength(1);
    expect(result.applicants[0]?.eligibilityStatusCode).toBe('ELIGIBLE');
  });
});
