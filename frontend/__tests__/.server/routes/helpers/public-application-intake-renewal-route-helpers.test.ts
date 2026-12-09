import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { ClientApplicationRenewalEligibleDto } from '~/.server/domain/dtos';
import { getAllowedTypeOfApplication } from '~/.server/routes/helpers/base-application-route-helpers';
import { validatePublicApplicationIntakeAdultStateForReview } from '~/.server/routes/helpers/public-application-intake-adult-route-helpers';
import { validatePublicApplicationRenewalAdultStateForReview } from '~/.server/routes/helpers/public-application-renewal-adult-route-helpers';
import type { PublicApplicationState } from '~/.server/routes/helpers/public-application-route-helpers';
import { getEnv } from '~/.server/utils/env-utils';

vi.mock(import('~/.server/utils/env-utils'));
vi.mock(import('~/.server/routes/helpers/base-application-route-helpers'), async (importOriginal) => ({
  ...(await importOriginal()),
  getAllowedTypeOfApplication: vi.fn(),
}));

vi.mocked(getEnv, { partial: true }).mockReturnValue({
  COMMUNICATION_METHOD_GC_DIGITAL_ID: 'digital',
  COMMUNICATION_METHOD_SUNLIFE_EMAIL_ID: 'email',
  MARITAL_STATUS_CODE_COMMON_LAW: 'common-law',
  MARITAL_STATUS_CODE_MARRIED: 'married',
});
vi.mocked(getAllowedTypeOfApplication).mockReturnValue(['adult', 'children', 'family']);

const params = { id: '00000000-0000-0000-0000-000000000000', lang: 'en' };

const baseState = {
  id: params.id,
  channelCode: 'public',
  context: 'intake',
  lastUpdatedOn: '2026-07-01T00:00:00.000Z',
  applicationYear: { applicationYearId: 'year-2025', taxYear: '2025', dependentEligibilityEndDate: '2027-06-30' },
  children: [],
  termsAndConditions: { acknowledgeTerms: true, acknowledgePrivacy: true, shareData: true },
  hasFiledTaxes: true,
  typeOfApplication: 'adult',
  applicantInformation: { firstName: 'John', lastName: 'Doe', dateOfBirth: '1980-01-01', socialInsuranceNumber: '123456782', memberId: '00000000001' },
} as const satisfies PublicApplicationState;

function getRedirectLocation(fn: () => unknown): string | null {
  try {
    fn();
  } catch (error) {
    if (error instanceof Response) {
      return error.headers.get('Location');
    }

    throw error;
  }

  throw new Error('Expected a redirect to be thrown');
}

describe('validatePublicApplicationIntakeAdultStateForReview', () => {
  it('redirects to your application when the context is renewal', () => {
    const state = { ...baseState, context: 'renewal', clientApplication: mock<ClientApplicationRenewalEligibleDto>() } satisfies PublicApplicationState;

    expect(getRedirectLocation(() => validatePublicApplicationIntakeAdultStateForReview({ params, state }))).toBe('/en/application/00000000-0000-0000-0000-000000000000/your-application');
  });

  it('redirects to contact information once marital status is complete', () => {
    const state = { ...baseState, maritalStatus: 'single' } satisfies PublicApplicationState;

    expect(getRedirectLocation(() => validatePublicApplicationIntakeAdultStateForReview({ params, state }))).toBe('/en/application/00000000-0000-0000-0000-000000000000/intake/adult/contact-information');
  });
});

describe('validatePublicApplicationRenewalAdultStateForReview', () => {
  it('redirects to your application when the context is intake', () => {
    expect(getRedirectLocation(() => validatePublicApplicationRenewalAdultStateForReview({ params, state: baseState }))).toBe('/en/application/00000000-0000-0000-0000-000000000000/your-application');
  });

  it('redirects to your application when there is no client application', () => {
    const state = { ...baseState, context: 'renewal' } satisfies PublicApplicationState;

    expect(getRedirectLocation(() => validatePublicApplicationRenewalAdultStateForReview({ params, state }))).toBe('/en/application/00000000-0000-0000-0000-000000000000/your-application');
  });

  it('redirects to marital status when marital status is missing', () => {
    const state = { ...baseState, context: 'renewal', clientApplication: mock<ClientApplicationRenewalEligibleDto>() } satisfies PublicApplicationState;

    expect(getRedirectLocation(() => validatePublicApplicationRenewalAdultStateForReview({ params, state }))).toBe('/en/application/00000000-0000-0000-0000-000000000000/renewal/adult/marital-status');
  });
});
