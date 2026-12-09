import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { ClientApplicationRenewalEligibleDto } from '~/.server/domain/dtos';
import type { ApplicationFlow, PublicApplicationState } from '~/.server/routes/helpers/public-application-route-helpers';
import { getInitialApplicationFlowUrl, getPublicApplicantSin, getPublicChildrenSins, getPublicPartnerSin, validateApplicationFlow } from '~/.server/routes/helpers/public-application-route-helpers';

vi.mock(import('~/.server/logging'));

const params = { id: '00000000-0000-0000-0000-000000000000', lang: 'en' };
const applicantInformation = { firstName: 'John', lastName: 'Doe', dateOfBirth: '1980-01-01', socialInsuranceNumber: '123456782' };

function getRedirectLocation(fn: () => void): string | null {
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

describe('public-application-route-helpers', () => {
  describe('getInitialApplicationFlowUrl', () => {
    it.each<[ApplicationFlow, string]>([
      ['entry', '/en/application/00000000-0000-0000-0000-000000000000/eligibility-requirements'],
      ['intake-adult', '/en/application/00000000-0000-0000-0000-000000000000/intake/adult/marital-status'],
      ['intake-children', '/en/application/00000000-0000-0000-0000-000000000000/intake/children/parent-or-guardian'],
      ['intake-family', '/en/application/00000000-0000-0000-0000-000000000000/intake/family/marital-status'],
      ['intake-delegate', '/en/application/00000000-0000-0000-0000-000000000000/application-delegate'],
      ['renewal-adult', '/en/application/00000000-0000-0000-0000-000000000000/renewal/adult/marital-status'],
      ['renewal-children', '/en/application/00000000-0000-0000-0000-000000000000/renewal/children/parent-or-guardian'],
      ['renewal-family', '/en/application/00000000-0000-0000-0000-000000000000/renewal/family/marital-status'],
      ['renewal-delegate', '/en/application/00000000-0000-0000-0000-000000000000/application-delegate'],
    ])('returns the first page for %s', (applicationFlow, expected) => {
      expect(getInitialApplicationFlowUrl(applicationFlow, params)).toBe(expected);
    });
  });

  describe('validateApplicationFlow', () => {
    it('allows a matching intake flow', () => {
      const state = { id: 'flow', context: 'intake', typeOfApplication: 'adult', applicantInformation } satisfies Partial<PublicApplicationState>;

      expect(() => validateApplicationFlow(state, params, ['intake-adult'])).not.toThrow();
    });

    it('allows a matching renewal flow with a client application', () => {
      const state = { id: 'flow', context: 'renewal', typeOfApplication: 'children', applicantInformation, clientApplication: mock<ClientApplicationRenewalEligibleDto>() } satisfies Partial<PublicApplicationState>;

      expect(() => validateApplicationFlow(state, params, ['renewal-children'])).not.toThrow();
    });

    it('redirects to the application entry when applicant information is missing', () => {
      const state = { id: 'flow', context: 'intake', typeOfApplication: 'adult' } satisfies Partial<PublicApplicationState>;

      expect(getRedirectLocation(() => validateApplicationFlow(state, params, ['intake-adult']))).toBe('/en/application/00000000-0000-0000-0000-000000000000/eligibility-requirements');
    });

    it('redirects to the current flow entry when the flow is not allowed', () => {
      const state = { id: 'flow', context: 'renewal', typeOfApplication: 'adult', applicantInformation, clientApplication: mock<ClientApplicationRenewalEligibleDto>() } satisfies Partial<PublicApplicationState>;

      expect(getRedirectLocation(() => validateApplicationFlow(state, params, ['intake-adult']))).toBe('/en/application/00000000-0000-0000-0000-000000000000/renewal/adult/marital-status');
    });

    it('redirects to the application entry when a renewal has no client application', () => {
      const state = { id: 'flow', context: 'renewal', typeOfApplication: 'adult', applicantInformation } satisfies Partial<PublicApplicationState>;

      expect(getRedirectLocation(() => validateApplicationFlow(state, params, ['renewal-adult']))).toBe('/en/application/00000000-0000-0000-0000-000000000000/eligibility-requirements');
    });
  });
  describe('getPublicApplicantSin', () => {
    it('returns the applicant SIN when set', () => {
      const state = {
        applicantInformation: { socialInsuranceNumber: '123456782' },
      } as const;

      expect(getPublicApplicantSin(state)).toBe('123456782');
    });

    it('returns undefined when applicantInformation is absent', () => {
      const state = {
        applicantInformation: undefined,
      } as const;

      expect(getPublicApplicantSin(state)).toBeUndefined();
    });
  });

  describe('getPublicPartnerSin', () => {
    it('returns the partner SIN when set', () => {
      const state = {
        partnerInformation: { socialInsuranceNumber: '123456782' },
      } as const;

      expect(getPublicPartnerSin(state)).toBe('123456782');
    });

    it('returns undefined when partnerInformation is absent', () => {
      const state = {
        partnerInformation: undefined,
      } as const;

      expect(getPublicPartnerSin(state)).toBeUndefined();
    });
  });

  describe('getPublicChildrenSins', () => {
    it('returns all children SINs when no excludeChildId is given', () => {
      const state = {
        children: [
          { id: 'a', information: { socialInsuranceNumber: '123456782' } },
          { id: 'b', information: { socialInsuranceNumber: '520325317' } },
        ],
      } as const;

      expect(getPublicChildrenSins(state)).toEqual(['123456782', '520325317']);
    });

    it('excludes the child matching excludeChildId', () => {
      const state = {
        children: [
          { id: 'a', information: { socialInsuranceNumber: '123456782' } },
          { id: 'b', information: { socialInsuranceNumber: '520325317' } },
        ],
      } as const;

      expect(getPublicChildrenSins(state, 'a')).toEqual(['520325317']);
    });

    it('returns undefined entries for children with no information', () => {
      const state = {
        children: [
          { id: 'a', information: undefined },
          { id: 'b', information: { socialInsuranceNumber: '123456782' } },
        ],
      } as const;

      expect(getPublicChildrenSins(state)).toEqual([undefined, '123456782']);
    });

    it('returns an empty array when no children exist', () => {
      const state = { children: [] } as const;

      expect(getPublicChildrenSins(state)).toEqual([]);
    });
  });
});
