import { RouterContextProvider } from 'react-router';

import { Option } from 'effect';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { MockProxy } from 'vitest-mock-extended';

import { sessionStoragesContext } from '~/.server/context/session-storages-context';
import type { ClientApplicationRenewalEligibleDto } from '~/.server/domain/dtos';
import { contextStorageMiddleware } from '~/.server/middlewares/context-storage';
import type { SessionStorages } from '~/.server/routes/data/session-storage-registry';
import type { ApplicationFlow, PublicApplicationState } from '~/.server/routes/helpers/public-application-route-helpers';
import {
  clearPublicApplicationState,
  getInitialApplicationFlowUrl,
  getPublicApplicantSin,
  getPublicApplicationState,
  getPublicChildrenSins,
  getPublicPartnerSin,
  savePublicApplicationState,
  validateApplicationFlow,
} from '~/.server/routes/helpers/public-application-route-helpers';
import { getEnv } from '~/.server/utils/env-utils';

vi.mock(import('~/.server/logging'));
vi.mock(import('~/.server/utils/env-utils'));

vi.mocked(getEnv, { partial: true }).mockReturnValue({
  CDCP_WEBSITE_APPLY_URL_EN: 'https://www.canada.ca/en/services/benefits/dental/dental-care-plan/apply.html',
  CDCP_WEBSITE_APPLY_URL_FR: 'https://www.canada.ca/fr/services/prestations/dentaire/regime-soins-dentaires/demande.html',
  SESSION_EXPIRES_SECONDS: 1200,
});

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

function createSubmittedPublicState(): PublicApplicationState {
  return mock<PublicApplicationState>({
    id: 'app-456',
    channelCode: 'public',
    context: 'renewal',
    typeOfApplication: 'adult',
    submissionInfo: { confirmationCode: '1234567890123', submittedOn: '2026-07-01T00:00:00Z' },
  });
}

async function runInPublicRequest<T>(urlValue: string, state: PublicApplicationState, fn: (store: MockProxy<SessionStorages['publicApplication']>) => Promise<T>): Promise<T> {
  const store = mock<SessionStorages['publicApplication']>({ sessionId: 'sess-2' });
  store.find.mockResolvedValue(Option.some(state));
  store.set.mockResolvedValue();
  store.delete.mockResolvedValue();

  const context = new RouterContextProvider();
  context.set(sessionStoragesContext, mock<SessionStorages>({ publicApplication: store }));
  const url = new URL(urlValue);
  let result!: T;

  await contextStorageMiddleware({ context, params: {}, request: new Request(url), url, pattern: '' }, async () => {
    result = await fn(store);
    return new Response(null, { status: 204 });
  });

  return result;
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

  describe('post-submission guard', () => {
    beforeEach(() => {
      vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:05:00Z') });
    });

    it('redirects spoke and entry routes to confirmation and prevents saving after submission', async () => {
      const state = createSubmittedPublicState();
      const params = { id: 'app-456', lang: 'en' };

      const getRedirect = await runInPublicRequest('https://localhost/en/application/app-456/email', state, async () => {
        try {
          await getPublicApplicationState({ params });
          return null;
        } catch (thrown) {
          return thrown;
        }
      });

      expect(getRedirect).toBeInstanceOf(Response);
      expect((getRedirect as Response).status).toBe(302);
      expect((getRedirect as Response).headers.get('Location')).toBe('/en/application/app-456/renewal/adult/confirmation');

      const saveSpy = vi.fn();
      const saveRedirect = await runInPublicRequest('https://localhost/en/application/app-456/email', state, async (store) => {
        store.set.mockImplementation(saveSpy);

        try {
          await savePublicApplicationState({ params, state: { email: 'tampered@example.ca' } });
          return null;
        } catch (thrown) {
          return thrown;
        }
      });

      expect(saveRedirect).toBeInstanceOf(Response);
      expect((saveRedirect as Response).headers.get('Location')).toBe('/en/application/app-456/renewal/adult/confirmation');
      expect(saveSpy).not.toHaveBeenCalled();
    });

    it('allows reading and clearing submitted state on the confirmation route, and redirects clears from non-confirmation routes', async () => {
      const state = createSubmittedPublicState();
      const params = { id: 'app-456', lang: 'en' };
      const confirmationUrl = 'https://localhost/en/application/app-456/renewal/adult/confirmation';

      const loaded = await runInPublicRequest(confirmationUrl, state, async () => {
        return await getPublicApplicationState({ params });
      });

      expect(loaded.submissionInfo).toEqual(state.submissionInfo);

      let deleteCalls = 0;
      await runInPublicRequest(confirmationUrl, state, async (store) => {
        await clearPublicApplicationState({ params });
        deleteCalls = store.delete.mock.calls.length;
      });

      expect(deleteCalls).toBe(1);

      const deleteSpy = vi.fn();
      const clearRedirect = await runInPublicRequest('https://localhost/en/application/app-456/application-delegate', state, async (store) => {
        store.delete.mockImplementation(deleteSpy);

        try {
          await clearPublicApplicationState({ params });
          return null;
        } catch (thrown) {
          return thrown;
        }
      });

      expect(clearRedirect).toBeInstanceOf(Response);
      expect((clearRedirect as Response).headers.get('Location')).toBe('/en/application/app-456/renewal/adult/confirmation');
      expect(deleteSpy).not.toHaveBeenCalled();
    });
  });
});
