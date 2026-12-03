import { RouterContextProvider } from 'react-router';

import { Option } from 'effect';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { MockProxy } from 'vitest-mock-extended';

import { sessionStoragesContext } from '~/.server/context/session-storages-context';
import { contextStorageMiddleware } from '~/.server/middlewares/context-storage';
import type { SessionStorages } from '~/.server/routes/data/session-storage-registry';
import {
  clearProtectedApplicationState,
  getProtectedApplicantSin,
  getProtectedApplicationState,
  getProtectedChildrenSins,
  getProtectedPartnerSin,
  saveProtectedApplicationState,
  shouldSkipMaritalStatus,
} from '~/.server/routes/helpers/protected-application-route-helpers';
import type { ProtectedApplicationState } from '~/.server/routes/helpers/protected-application-route-helpers';
import { getEnv } from '~/.server/utils/env-utils';

vi.mock(import('~/.server/utils/env-utils'));

vi.mocked(getEnv, { partial: true }).mockReturnValue({
  CDCP_WEBSITE_APPLY_URL_EN: 'https://www.canada.ca/en/services/benefits/dental/dental-care-plan/apply.html',
  CDCP_WEBSITE_APPLY_URL_FR: 'https://www.canada.ca/fr/services/prestations/dentaire/regime-soins-dentaires/demande.html',
  SESSION_EXPIRES_SECONDS: 1200,
});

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
  describe('shouldSkipMaritalStatus', () => {
    it('returns false when client application is undefined', () => {
      const state = {
        context: 'renewal',
        clientApplication: undefined,
      } as const;

      expect(shouldSkipMaritalStatus(state)).toBe(false);
    });

    it('returns false when input model is full', () => {
      const state = {
        context: 'renewal',
        clientApplication: {
          inputModel: 'full',
        },
      } as const;

      expect(shouldSkipMaritalStatus(state)).toBe(false);
    });

    it('returns true when input model is simplified', () => {
      const state = {
        context: 'renewal',
        clientApplication: {
          inputModel: 'simplified',
        },
      } as const;

      expect(shouldSkipMaritalStatus(state)).toBe(true);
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
