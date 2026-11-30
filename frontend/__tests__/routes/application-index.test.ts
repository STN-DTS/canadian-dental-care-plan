// @vitest-environment node

import type { RouterContextProvider } from 'react-router';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock, mockFn } from 'vitest-mock-extended';

import type { AppContainerProvider } from '~/.server/app-container-provider';
import type { AuditService } from '~/.server/audit/audit-service';
import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import type { ApplicationYearResultDto, ClientApplicationRenewalEligibleDto } from '~/.server/domain/dtos';
import type { ApplicationYearService, ClientApplicationRenewalEligibilityService } from '~/.server/domain/services';
import { isWithinRenewalPeriod, startProtectedApplicationState } from '~/.server/routes/helpers/protected-application-route-helpers';
import { startApplicationState } from '~/.server/routes/helpers/public-application-route-helpers';
import { getFixedT, getLocale } from '~/.server/utils/locale-utils';
import type { UserinfoToken } from '~/.server/utils/raoidc-utils';
import type { Session } from '~/.server/web/session';
import { loader as protectedLoader } from '~/routes/protected/application/index';
import { loader as publicLoader } from '~/routes/public/application/index';

vi.mock(import('~/.server/routes/helpers/protected-application-route-helpers'));
vi.mock(import('~/.server/routes/helpers/public-application-route-helpers'));
vi.mock(import('~/.server/utils/locale-utils'));

const applicationYear: ApplicationYearResultDto = {
  applicationYearId: 'synthetic-year',
  applicationYear: '2026',
  taxYear: '2025',
  dependentEligibilityEndDate: '2027-06-30',
};

function createHarness() {
  const applicationYearService = mock<ApplicationYearService>();
  applicationYearService.getIntakeApplicationYear.mockResolvedValue(applicationYear);
  const renewalService = mock<ClientApplicationRenewalEligibilityService>();
  const session = mock<Session>();
  session.get.calledWith('userInfoToken').mockReturnValue(mock<UserinfoToken>({ sub: 'synthetic-user', sin: '999999999' }));
  const container = mock<AppContainerProvider>();
  container.get.calledWith(TYPES.ApplicationYearService).mockReturnValue(applicationYearService);
  container.get.calledWith(TYPES.ClientApplicationRenewalEligibilityService).mockReturnValue(renewalService);
  container.get.calledWith(TYPES.AuditService).mockReturnValue(mock<AuditService>());
  const context = mock<Readonly<RouterContextProvider>>();
  context.get.calledWith(appContext).mockReturnValue({ appContainer: container, session });
  const args = {
    request: new Request('https://example.test/en/application'),
    url: new URL('https://example.test/en/application'),
    params: { lang: 'en' },
    pattern: '',
    context,
  };
  return { applicationYearService, renewalService, session, args };
}

describe('Application index loaders', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z') });
    vi.mocked(getFixedT).mockResolvedValue(mockFn<Awaited<ReturnType<typeof getFixedT>>>().mockReturnValue('Application'));
    vi.mocked(getLocale).mockReturnValue('en');
    vi.mocked(isWithinRenewalPeriod).mockReturnValue(false);
    vi.mocked(startApplicationState).mockResolvedValue(mock<Awaited<ReturnType<typeof startApplicationState>>>({ id: 'synthetic-application' }));
    vi.mocked(startProtectedApplicationState).mockResolvedValue(mock<Awaited<ReturnType<typeof startProtectedApplicationState>>>({ id: 'synthetic-application' }));
  });

  it('awaits the application year before starting public intake', async () => {
    const { applicationYearService, session, args } = createHarness();
    await expect(publicLoader(args)).resolves.toMatchObject({ id: 'synthetic-application', locale: 'en' });
    expect(applicationYearService.getIntakeApplicationYear).toHaveBeenCalledExactlyOnceWith('2026-07-01');
    expect(startApplicationState).toHaveBeenCalledExactlyOnceWith({ session, applicationYear });
  });

  it('awaits the application year before starting protected intake', async () => {
    const { applicationYearService, session, args } = createHarness();
    await expect(protectedLoader(args)).resolves.toMatchObject({ id: 'synthetic-application' });
    expect(applicationYearService.getIntakeApplicationYear).toHaveBeenCalledExactlyOnceWith('2026-07-01');
    expect(startProtectedApplicationState).toHaveBeenCalledExactlyOnceWith({ session, applicationYear, clientApplication: undefined });
  });

  it('passes the resolved application year to protected renewal eligibility', async () => {
    vi.mocked(isWithinRenewalPeriod).mockReturnValue(true);
    const { renewalService, session, args } = createHarness();
    const clientApplication = mock<ClientApplicationRenewalEligibleDto>();
    renewalService.getClientApplicationRenewalEligibilityBySin.mockResolvedValue({ result: 'ELIGIBLE', clientApplication });

    await protectedLoader(args);

    expect(renewalService.getClientApplicationRenewalEligibilityBySin).toHaveBeenCalledExactlyOnceWith({ sin: '999999999', applicationYear });
    expect(startProtectedApplicationState).toHaveBeenCalledExactlyOnceWith({ session, applicationYear, clientApplication });
  });

  it.each([
    { name: 'public', loader: publicLoader },
    { name: 'protected', loader: protectedLoader },
  ])('propagates application-year failures before starting $name state', async ({ loader }) => {
    const { applicationYearService, args } = createHarness();
    const error = new Error('No matching application year');
    applicationYearService.getIntakeApplicationYear.mockRejectedValue(error);

    await expect(loader(args)).rejects.toBe(error);
    expect(startApplicationState).not.toHaveBeenCalled();
    expect(startProtectedApplicationState).not.toHaveBeenCalled();
  });
});
