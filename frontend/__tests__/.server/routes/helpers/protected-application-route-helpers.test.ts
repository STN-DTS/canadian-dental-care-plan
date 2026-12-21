import { RouterContextProvider } from 'react-router';

import { Option } from 'effect';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { MockProxy } from 'vitest-mock-extended';

import { sessionStoragesContext } from '~/.server/context/session-storages-context';
import type { ClientApplicationRenewalEligibleDto } from '~/.server/domain/dtos';
import { contextStorageMiddleware } from '~/.server/middlewares/context-storage';
import type { SessionStorages } from '~/.server/routes/data/session-storage-registry';
import {
  clearProtectedApplicationState,
  getEligibilityRequirementsRouteId,
  getInitialApplicationFlowUrl,
  getProtectedApplicantSin,
  getProtectedApplicationState,
  getProtectedChildrenSins,
  getProtectedPartnerSin,
  saveProtectedApplicationState,
  validateApplicationFlow,
  validateProtectedApplicationContext,
} from '~/.server/routes/helpers/protected-application-route-helpers';
import type { ApplicationFlow, ProtectedApplicationContextState, ProtectedApplicationState } from '~/.server/routes/helpers/protected-application-route-helpers';
import { getEnv } from '~/.server/utils/env-utils';

vi.mock(import('~/.server/logging'));
vi.mock(import('~/.server/utils/env-utils'));

vi.mocked(getEnv, { partial: true }).mockReturnValue({
  CDCP_WEBSITE_APPLY_URL_EN: 'https://www.canada.ca/en/services/benefits/dental/dental-care-plan/apply.html',
  CDCP_WEBSITE_APPLY_URL_FR: 'https://www.canada.ca/fr/services/prestations/dentaire/regime-soins-dentaires/demande.html',
  SESSION_EXPIRES_SECONDS: 1200,
});

const appId = '00000000-0000-0000-0000-000000000000';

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

function createSubmittedProtectedState(): ProtectedApplicationState {
  return mock<ProtectedApplicationState>({
    id: 'app-123',
    channelCode: 'protected',
    context: 'renewal',
    typeOfApplication: 'adult',
    submissionInfo: { confirmationCode: '1234567890123', submittedOn: '2026-07-01T00:00:00Z' },
  });
}

async function runInProtectedRequest<T>(urlValue: string, state: ProtectedApplicationState, fn: (store: MockProxy<SessionStorages['protectedApplication']>) => Promise<T>): Promise<T> {
  const store = mock<SessionStorages['protectedApplication']>({ sessionId: 'sess-1' });
  store.find.mockResolvedValue(Option.some(state));
  store.set.mockResolvedValue();
  store.delete.mockResolvedValue();

  const context = new RouterContextProvider();
  context.set(sessionStoragesContext, mock<SessionStorages>({ protectedApplication: store }));
  const url = new URL(urlValue);
  let result!: T;

  await contextStorageMiddleware({ context, params: {}, request: new Request(url), url, pattern: '' }, async () => {
    result = await fn(store);
    return new Response(null, { status: 204 });
  });

  return result;
}

describe('protected-application-route-helpers', () => {
  describe('getEligibilityRequirementsRouteId', () => {
    it.each<[ProtectedApplicationContextState, string]>([
      ['intake', 'protected/application/$id/intake/eligibility-requirements'],
      ['renewal', 'protected/application/$id/renewal/eligibility-requirements'],
    ])('returns the %s eligibility-requirements route id', (context, expected) => {
      expect(getEligibilityRequirementsRouteId(context)).toBe(expected);
    });
  });

  describe('getInitialApplicationFlowUrl', () => {
    it.each<[ApplicationFlow, 'en' | 'fr', string]>([
      ['intake-entry', 'en', `/en/protected/application/${appId}/intake/eligibility-requirements`],
      ['intake-entry', 'fr', `/fr/protege/demande/${appId}/admission/criteres-admissibilite`],
      ['renewal-entry', 'en', `/en/protected/application/${appId}/renewal/eligibility-requirements`],
      ['renewal-entry', 'fr', `/fr/protege/demande/${appId}/renouvellement/criteres-admissibilite`],
    ])('returns the %s entry path in %s', (applicationFlow, lang, expected) => {
      expect(getInitialApplicationFlowUrl(applicationFlow, { id: appId, lang })).toBe(expected);
    });
  });

  describe('validateApplicationFlow', () => {
    it('allows a matching intake flow', () => {
      const state = { id: appId, context: 'intake', typeOfApplication: 'adult', clientApplication: undefined } as const;

      expect(() => validateApplicationFlow(state, { id: appId, lang: 'en' }, ['intake-adult'])).not.toThrow();
    });

    it('allows a matching renewal flow with a client application', () => {
      const state = { id: appId, context: 'renewal', typeOfApplication: 'children', clientApplication: mock<ClientApplicationRenewalEligibleDto>() } as const;

      expect(() => validateApplicationFlow(state, { id: appId, lang: 'en' }, ['renewal-children'])).not.toThrow();
    });

    it.each<[ProtectedApplicationContextState, 'en' | 'fr', string]>([
      ['intake', 'en', `/en/protected/application/${appId}/intake/eligibility-requirements`],
      ['intake', 'fr', `/fr/protege/demande/${appId}/admission/criteres-admissibilite`],
      ['renewal', 'en', `/en/protected/application/${appId}/renewal/eligibility-requirements`],
      ['renewal', 'fr', `/fr/protege/demande/${appId}/renouvellement/criteres-admissibilite`],
    ])('redirects to the %s entry route in %s when typeOfApplication is missing', (context, lang, expected) => {
      const state = { id: appId, context, typeOfApplication: undefined, clientApplication: undefined } as const;

      expect(getRedirectLocation(() => validateApplicationFlow(state, { id: appId, lang }, ['intake-adult', 'renewal-adult']))).toBe(expected);
    });

    it.each<['en' | 'fr', string]>([
      ['en', `/en/protected/application/${appId}/renewal/eligibility-requirements`],
      ['fr', `/fr/protege/demande/${appId}/renouvellement/criteres-admissibilite`],
    ])('redirects to the renewal entry route in %s when a renewal has no client application', (lang, expected) => {
      const state = { id: appId, context: 'renewal', typeOfApplication: 'adult', clientApplication: undefined } as const;

      expect(getRedirectLocation(() => validateApplicationFlow(state, { id: appId, lang }, ['renewal-adult']))).toBe(expected);
    });
  });

  describe('validateProtectedApplicationContext', () => {
    it.each<[ProtectedApplicationContextState]>([['intake'], ['renewal']])('allows a matching %s context', (context) => {
      const state = mock<ProtectedApplicationState>({ id: appId, context });

      expect(() => validateProtectedApplicationContext(state, { id: appId, lang: 'en' }, context)).not.toThrow();
    });

    it.each<[ProtectedApplicationContextState, ProtectedApplicationContextState, 'en' | 'fr', string]>([
      ['intake', 'renewal', 'en', `/en/protected/application/${appId}/intake/eligibility-requirements`],
      ['intake', 'renewal', 'fr', `/fr/protege/demande/${appId}/admission/criteres-admissibilite`],
      ['renewal', 'intake', 'en', `/en/protected/application/${appId}/renewal/eligibility-requirements`],
      ['renewal', 'intake', 'fr', `/fr/protege/demande/${appId}/renouvellement/criteres-admissibilite`],
    ])('redirects %s state expecting %s to the state context entry route in %s', (context, expectedContext, lang, expected) => {
      const state = mock<ProtectedApplicationState>({ id: appId, context });

      expect(getRedirectLocation(() => validateProtectedApplicationContext(state, { id: appId, lang }, expectedContext))).toBe(expected);
    });
  });

  describe('getProtectedApplicantSin', () => {
    it('returns the intake SIN when context is intake', () => {
      const state = {
        context: 'intake',
        applicantInformation: { socialInsuranceNumber: '123456782' },
        clientApplication: { applicantInformation: { socialInsuranceNumber: '520325317' } },
      } as const;

      expect(getProtectedApplicantSin(state)).toBe('123456782');
    });

    it('returns the renewal SIN when context is renewal', () => {
      const state = {
        context: 'renewal',
        applicantInformation: { socialInsuranceNumber: '123456782' },
        clientApplication: { applicantInformation: { socialInsuranceNumber: '520325317' } },
      } as const;

      expect(getProtectedApplicantSin(state)).toBe('520325317');
    });

    it('returns undefined when applicantInformation is absent in intake context', () => {
      const state = {
        context: 'intake',
        applicantInformation: undefined,
        clientApplication: undefined,
      } as const;

      expect(getProtectedApplicantSin(state)).toBeUndefined();
    });

    it('returns undefined when clientApplication is absent in renewal context', () => {
      const state = {
        context: 'renewal',
        applicantInformation: undefined,
        clientApplication: undefined,
      } as const;

      expect(getProtectedApplicantSin(state)).toBeUndefined();
    });
  });

  describe('getProtectedPartnerSin', () => {
    it('returns the partner SIN when set', () => {
      const state = {
        partnerInformation: { socialInsuranceNumber: '123456782' },
      } as const;

      expect(getProtectedPartnerSin(state)).toBe('123456782');
    });

    it('returns undefined when partnerInformation is absent', () => {
      const state = {
        partnerInformation: undefined,
      } as const;

      expect(getProtectedPartnerSin(state)).toBeUndefined();
    });
  });

  describe('getProtectedChildrenSins', () => {
    it('returns all children SINs when no excludeChildId is given', () => {
      const state = {
        children: [
          { id: 'a', information: { socialInsuranceNumber: '123456782' } },
          { id: 'b', information: { socialInsuranceNumber: '520325317' } },
        ],
      } as const;

      expect(getProtectedChildrenSins(state)).toEqual(['123456782', '520325317']);
    });

    it('excludes the child matching excludeChildId', () => {
      const state = {
        children: [
          { id: 'a', information: { socialInsuranceNumber: '123456782' } },
          { id: 'b', information: { socialInsuranceNumber: '520325317' } },
        ],
      } as const;

      expect(getProtectedChildrenSins(state, 'a')).toEqual(['520325317']);
    });

    it('returns undefined entries for children with no information', () => {
      const state = {
        children: [
          { id: 'a', information: undefined },
          { id: 'b', information: { socialInsuranceNumber: '123456782' } },
        ],
      } as const;

      expect(getProtectedChildrenSins(state)).toEqual([undefined, '123456782']);
    });

    it('returns an empty array when no children exist', () => {
      const state = { children: [] } as const;

      expect(getProtectedChildrenSins(state)).toEqual([]);
    });
  });

  describe('post-submission guard', () => {
    beforeEach(() => {
      vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:05:00Z') });
    });

    it('redirects spoke and entry routes to confirmation and prevents saving after submission', async () => {
      const state = createSubmittedProtectedState();
      const params = { id: 'app-123', lang: 'en' };

      const getRedirect = await runInProtectedRequest('https://localhost/en/protected/application/app-123/email', state, async () => {
        try {
          await getProtectedApplicationState({ params });
          return null;
        } catch (thrown) {
          return thrown;
        }
      });

      expect(getRedirect).toBeInstanceOf(Response);
      expect((getRedirect as Response).status).toBe(302);
      expect((getRedirect as Response).headers.get('Location')).toBe('/en/protected/application/app-123/renewal/adult/confirmation');

      const saveSpy = vi.fn();
      const saveRedirect = await runInProtectedRequest('https://localhost/en/protected/application/app-123/email', state, async (store) => {
        store.set.mockImplementation(saveSpy);

        try {
          await saveProtectedApplicationState({ params, state: { email: 'tampered@example.ca' } });
          return null;
        } catch (thrown) {
          return thrown;
        }
      });

      expect(saveRedirect).toBeInstanceOf(Response);
      expect((saveRedirect as Response).headers.get('Location')).toBe('/en/protected/application/app-123/renewal/adult/confirmation');
      expect(saveSpy).not.toHaveBeenCalled();
    });

    it('allows reading and clearing submitted state on the confirmation route, and redirects clears from non-confirmation routes', async () => {
      const state = createSubmittedProtectedState();
      const params = { id: 'app-123', lang: 'en' };
      const confirmationUrl = 'https://localhost/en/protected/application/app-123/renewal/adult/confirmation';

      const loaded = await runInProtectedRequest(confirmationUrl, state, async () => {
        return await getProtectedApplicationState({ params });
      });

      expect(loaded.submissionInfo).toEqual(state.submissionInfo);

      let deleteCalls = 0;
      await runInProtectedRequest(confirmationUrl, state, async (store) => {
        await clearProtectedApplicationState({ params });
        deleteCalls = store.delete.mock.calls.length;
      });

      expect(deleteCalls).toBe(1);

      const deleteSpy = vi.fn();
      const clearRedirect = await runInProtectedRequest('https://localhost/en/protected/application/app-123/application-delegate', state, async (store) => {
        store.delete.mockImplementation(deleteSpy);

        try {
          await clearProtectedApplicationState({ params });
          return null;
        } catch (thrown) {
          return thrown;
        }
      });

      expect(clearRedirect).toBeInstanceOf(Response);
      expect((clearRedirect as Response).headers.get('Location')).toBe('/en/protected/application/app-123/renewal/adult/confirmation');
      expect(deleteSpy).not.toHaveBeenCalled();
    });
  });
});
