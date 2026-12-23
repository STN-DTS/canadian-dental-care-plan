import { RouterContextProvider } from 'react-router';

import { Option } from 'effect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { TYPES } from '~/.server/constants/types-constant';
import { appContext } from '~/.server/context/app-context';
import type { AppContext } from '~/.server/context/app-context';
import { contextStorageMiddleware } from '~/.server/middlewares/context-storage';
import { countApplicationStateOutcome } from '~/.server/observability/application-state-metrics';
import { getSessionStorage } from '~/.server/routes/data/session-storage';
import { SessionStorageConfig } from '~/.server/routes/data/session-storage-config';
import { ProtectedApplicationStorageKey, PublicApplicationStorageKey } from '~/.server/routes/data/session-storage-keys';
import { SessionStorageRegistry } from '~/.server/routes/data/session-storage-registry';
import {
  clearProtectedApplicationState,
  getProtectedApplicationState,
  getSingleChildState as getProtectedSingleChildState,
  isWithinRenewalPeriod as isProtectedRenewalPeriod,
  removeChildState as removeProtectedChildState,
  saveProtectedApplicationState,
} from '~/.server/routes/helpers/protected-application-route-helpers';
import type { ProtectedApplicationState } from '~/.server/routes/helpers/protected-application-route-helpers';
import { loadPublicApplicationFullAdultState, loadPublicApplicationFullAdultStateForReview } from '~/.server/routes/helpers/public-application-full-adult-route-helpers';
import { loadPublicApplicationFullChildState, loadPublicApplicationFullChildStateForReview } from '~/.server/routes/helpers/public-application-full-child-route-helpers';
import { loadPublicApplicationFullFamilyState, loadPublicApplicationFullFamilyStateForReview } from '~/.server/routes/helpers/public-application-full-family-route-helpers';
import { clearPublicApplicationState, getPublicApplicationState, getSingleChildState, isWithinRenewalPeriod as isPublicRenewalPeriod, removeChildState, savePublicApplicationState } from '~/.server/routes/helpers/public-application-route-helpers';
import type { PublicApplicationState } from '~/.server/routes/helpers/public-application-route-helpers';
import { loadPublicApplicationSimplifiedAdultState, loadPublicApplicationSimplifiedAdultStateForReview } from '~/.server/routes/helpers/public-application-simplified-adult-route-helpers';
import { loadPublicApplicationSimplifiedChildState, loadPublicApplicationSimplifiedChildStateForReview } from '~/.server/routes/helpers/public-application-simplified-child-route-helpers';
import { loadPublicApplicationSimplifiedFamilyState, loadPublicApplicationSimplifiedFamilyStateForReview } from '~/.server/routes/helpers/public-application-simplified-family-route-helpers';
import { getEnv } from '~/.server/utils/env-utils';
import type { ServerEnv } from '~/.server/utils/env-utils';
import { deleteSingleton } from '~/.server/utils/instance-registry';
import type { Session } from '~/.server/web/session';

vi.mock(import('~/.server/observability/application-state-metrics'), () => ({ countApplicationStateOutcome: vi.fn() }));
vi.mock(import('~/.server/utils/env-utils'), () => ({ getEnv: vi.fn() }));
vi.mock(import('~/.server/utils/url-utils'), () => ({ getCdcpWebsiteApplyUrl: vi.fn(() => 'https://example.com/apply') }));

async function inRequestScope<T>(session: Session, fn: () => Promise<T>, urlValue = 'https://localhost/en/application'): Promise<T> {
  const appContainer = mock<AppContext['appContainer']>();
  const registry = new SessionStorageRegistry(new SessionStorageConfig(getEnv()));
  appContainer.get.calledWith(TYPES.SessionStorageRegistry).mockReturnValue(registry);
  const context = new RouterContextProvider();
  context.set(appContext, { appContainer, session });
  const url = new URL(urlValue);
  let result!: T;
  await contextStorageMiddleware({ context, params: {}, request: new Request(url), url, pattern: '' }, async () => {
    result = await fn();
    return new Response();
  });
  return result;
}

beforeEach(() => {
  deleteSingleton('sessionStore');
  deleteSingleton('stores');
  vi.mocked(countApplicationStateOutcome).mockClear();
  vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T12:00:00Z').epochMilliseconds });
  vi.mocked(getEnv).mockReturnValue(
    mock<ServerEnv>({
      RENEWAL_PERIOD_START_DATE: '2026-06-01T00:00:00.000Z',
      RENEWAL_PERIOD_END_DATE: '2026-06-30T23:59:59.999Z',
      SESSION_EXPIRES_SECONDS: 1200,
      SESSION_KEY_PREFIX: 'SESSION:',
      SESSION_STORAGE_TTL_OFFSET_SECONDS: 60,
      SESSION_STORAGE_MEMORY_MAX_SIZE: 1000,
      SESSION_STORAGE_TYPE: 'memory',
    }),
  );
});

afterEach(() => {
  vi.useRealTimers();
  deleteSingleton('sessionStore');
  deleteSingleton('stores');
});

describe.each([
  { channel: 'public' as const, isRenewalPeriod: isPublicRenewalPeriod },
  { channel: 'protected' as const, isRenewalPeriod: isProtectedRenewalPeriod },
])('$channel renewal period boundaries', ({ isRenewalPeriod }) => {
  it('includes both renewal endpoints but not the adjacent millisecond', () => {
    expect(isRenewalPeriod(Temporal.Instant.from('2026-05-31T23:59:59.999Z'))).toBe(false);
    expect(isRenewalPeriod(Temporal.Instant.from('2026-06-01T00:00:00.000Z'))).toBe(true);
    expect(isRenewalPeriod(Temporal.Instant.from('2026-06-30T23:59:59.999Z'))).toBe(true);
    expect(isRenewalPeriod(Temporal.Instant.from('2026-06-30T23:59:59.999999999Z'))).toBe(true);
    expect(isRenewalPeriod(Temporal.Instant.from('2026-07-01T00:00:00.000Z'))).toBe(false);
  });

  it('accepts renewal configuration with nanosecond precision', () => {
    vi.mocked(getEnv).mockReturnValue(
      mock<ServerEnv>({
        RENEWAL_PERIOD_START_DATE: '2026-06-01T00:00:00.000000000Z',
        RENEWAL_PERIOD_END_DATE: '2026-06-30T23:59:59.999111111Z',
        SESSION_EXPIRES_SECONDS: 1200,
        SESSION_KEY_PREFIX: 'SESSION:',
        SESSION_STORAGE_TTL_OFFSET_SECONDS: 60,
        SESSION_STORAGE_MEMORY_MAX_SIZE: 1000,
        SESSION_STORAGE_TYPE: 'memory',
      }),
    );

    expect(isRenewalPeriod(Temporal.Instant.from('2026-06-01T00:00:00.000Z'))).toBe(true);
    expect(isRenewalPeriod(Temporal.Instant.from('2026-06-30T23:59:59.999999999Z'))).toBe(true);
  });
});

describe('public application time boundaries', () => {
  const baseState = {
    id: 'flow',
    channelCode: 'public',
    context: 'intake',
    lastUpdatedOn: '2026-07-01T11:40:00.000Z',
    applicationYear: { applicationYearId: '1', taxYear: '2025', dependentEligibilityEndDate: '2026-06-30' },
    children: [],
  } as PublicApplicationState;

  const publicFlowKey = new PublicApplicationStorageKey({ flowId: 'flow' });

  it('extends state TTL on read and treats it as missing once idle past session storage TTL', async () => {
    const session = mock<Session>({ id: 'session' });
    await getSessionStorage(session).publicApplication.set(publicFlowKey, baseState);
    const args = { params: { id: 'flow', lang: 'en' } };

    // TTL is ceil(SESSION_EXPIRES_SECONDS (1200s) * 1.05) + SESSION_STORAGE_TTL_OFFSET_SECONDS (60s) = 1320s.
    // Reading just before expiry slides the TTL forward by another 1320s.
    vi.advanceTimersByTime(1_319_999);
    await expect(inRequestScope(session, async () => await getPublicApplicationState(args))).resolves.toMatchObject({ lastUpdatedOn: baseState.lastUpdatedOn });

    vi.advanceTimersByTime(2);
    await expect(inRequestScope(session, async () => await getPublicApplicationState(args))).resolves.toMatchObject({ lastUpdatedOn: baseState.lastUpdatedOn });

    // Going idle past the full 1320s TTL without reading evicts the state.
    vi.advanceTimersByTime(1_320_001);
    await expect(inRequestScope(session, async () => await getPublicApplicationState(args))).rejects.toThrow();
    await expect(getSessionStorage(session).publicApplication.find(publicFlowKey)).resolves.toEqual(Option.none());
    expect(countApplicationStateOutcome).toHaveBeenCalledExactlyOnceWith('public', 'missing');
  });

  it('counts state missing from storage', async () => {
    const session = mock<Session>({ id: 'session' });

    await expect(inRequestScope(session, async () => await getPublicApplicationState({ params: { id: 'flow', lang: 'en' } }))).rejects.toThrow();
    expect(countApplicationStateOutcome).toHaveBeenCalledExactlyOnceWith('public', 'missing');
  });

  it('expires submitted state at SESSION_EXPIRES_SECONDS after submittedOn even across sliding reads', async () => {
    const session = mock<Session>({ id: 'session' });
    const submittedState: PublicApplicationState = {
      ...baseState,
      inputModel: 'full',
      typeOfApplication: 'adult',
      submissionInfo: { confirmationCode: '1234567890123', submittedOn: '2026-07-01T12:00:00Z' },
    };
    await getSessionStorage(session).publicApplication.set(publicFlowKey, submittedState);
    const args = { params: { id: 'flow', lang: 'en' } };
    const confirmationUrl = 'https://localhost/en/application/flow/full/adult/confirmation';

    vi.advanceTimersByTime(1_199_999);
    await expect(inRequestScope(session, async () => await getPublicApplicationState(args), confirmationUrl)).resolves.toMatchObject({
      submissionInfo: submittedState.submissionInfo,
    });

    vi.advanceTimersByTime(1);
    await expect(inRequestScope(session, async () => await getPublicApplicationState(args), confirmationUrl)).rejects.toMatchObject({
      status: 302,
    });
    await expect(getSessionStorage(session).publicApplication.find(publicFlowKey)).resolves.toEqual(Option.none());
    expect(countApplicationStateOutcome).toHaveBeenCalledExactlyOnceWith('public', 'expired');
  });

  it('reads, updates, and clears only the current request session', async () => {
    const firstSession = mock<Session>({ id: 'first-session' });
    const secondSession = mock<Session>({ id: 'second-session' });
    const firstStore = getSessionStorage(firstSession).publicApplication;
    const secondStore = getSessionStorage(secondSession).publicApplication;
    const children = [{ id: 'first-child' }, { id: 'second-child' }];
    const secondState = { ...baseState, children, email: 'second@example.test' };
    const params = { id: 'flow', lang: 'en' };

    await firstStore.set(publicFlowKey, { ...baseState, children, email: 'first@example.test' });
    await secondStore.set(publicFlowKey, secondState);

    await inRequestScope(firstSession, async () => {
      await expect(getPublicApplicationState({ params })).resolves.toMatchObject({ email: 'first@example.test' });
      await expect(getSingleChildState({ params: { ...params, childId: 'first-child' } })).resolves.toMatchObject({ id: 'first-child', childNumber: 1, isNew: true });
      await expect(removeChildState({ params, childId: 'first-child' })).resolves.toMatchObject({ removedIndex: 0, childNumber: 1 });
      await expect(getPublicApplicationState({ params })).resolves.toMatchObject({ children: [{ id: 'second-child' }] });
      await expect(savePublicApplicationState({ params, state: { email: 'updated@example.test' } })).resolves.toMatchObject({ email: 'updated@example.test' });
      await clearPublicApplicationState({ params });
    });

    await expect(firstStore.find(publicFlowKey)).resolves.toEqual(Option.none());
    await expect(secondStore.find(publicFlowKey)).resolves.toEqual(Option.some(secondState));
  });

  it.each([
    { inputModel: 'full', typeOfApplication: 'adult', load: loadPublicApplicationFullAdultState, review: loadPublicApplicationFullAdultStateForReview },
    { inputModel: 'full', typeOfApplication: 'children', load: loadPublicApplicationFullChildState, review: loadPublicApplicationFullChildStateForReview },
    { inputModel: 'full', typeOfApplication: 'family', load: loadPublicApplicationFullFamilyState, review: loadPublicApplicationFullFamilyStateForReview },
    { inputModel: 'simplified', typeOfApplication: 'adult', load: loadPublicApplicationSimplifiedAdultState, review: loadPublicApplicationSimplifiedAdultStateForReview },
    { inputModel: 'simplified', typeOfApplication: 'children', load: loadPublicApplicationSimplifiedChildState, review: loadPublicApplicationSimplifiedChildStateForReview },
    { inputModel: 'simplified', typeOfApplication: 'family', load: loadPublicApplicationSimplifiedFamilyState, review: loadPublicApplicationSimplifiedFamilyStateForReview },
  ] as const)('loads $inputModel $typeOfApplication flow state from the active request', async ({ inputModel, typeOfApplication, load, review }) => {
    const firstSession = mock<Session>({ id: 'first-session' });
    const secondSession = mock<Session>({ id: 'second-session' });
    const clientApplication = {
      applicationYearId: '1',
      applicantInformation: { firstName: 'Test', lastName: 'Applicant', socialInsuranceNumber: '', clientId: 'client', clientNumber: 'client' },
      children: [],
      communicationPreferences: {},
      contactInformation: { mailingAddress: { address: 'Test', city: 'Test', country: 'CA' } },
      dateOfBirth: '2000-01-01',
      typeOfApplication,
      eligibleClientNumbers: [],
      inputModel: 'simplified',
      applicationCategoryCodeName: 'Renewal',
    } satisfies NonNullable<PublicApplicationState['clientApplication']>;
    const state = {
      ...baseState,
      context: inputModel === 'simplified' ? 'renewal' : 'intake',
      inputModel,
      typeOfApplication,
      clientApplication: inputModel === 'simplified' ? clientApplication : undefined,
    } satisfies PublicApplicationState;
    const requests = [
      { session: firstSession, email: 'first@example.test' },
      { session: secondSession, email: 'second@example.test' },
    ];
    const args = { params: { id: 'flow', lang: 'en' }, requestUrl: new URL('https://localhost/en/application/flow/your-application') };

    await Promise.all(requests.map(async ({ session, email }) => await getSessionStorage(session).publicApplication.set(publicFlowKey, { ...state, email })));
    await Promise.all(
      requests.map(
        async ({ session, email }) =>
          await inRequestScope(session, async () => {
            await expect(load(args)).resolves.toMatchObject({ email, inputModel, typeOfApplication });
            await expect(review(args)).rejects.toMatchObject({ status: 302 });
          }),
      ),
    );
  });
});

describe('protected application time boundaries', () => {
  const baseState = {
    id: 'flow',
    channelCode: 'protected',
    context: 'intake',
    lastUpdatedOn: '2026-07-01T11:40:00.000Z',
    applicationYear: { applicationYearId: '1', taxYear: '2025', dependentEligibilityEndDate: '2026-06-30' },
    children: [],
  } as ProtectedApplicationState;

  const protectedFlowKey = new ProtectedApplicationStorageKey({ flowId: 'flow' });

  it('extends state TTL on read and treats it as missing once idle past session storage TTL', async () => {
    const session = mock<Session>({ id: 'session' });
    await getSessionStorage(session).protectedApplication.set(protectedFlowKey, baseState);
    const args = { params: { id: 'flow', lang: 'en' } };

    vi.advanceTimersByTime(1_319_999);
    await expect(inRequestScope(session, async () => await getProtectedApplicationState(args))).resolves.toMatchObject({ lastUpdatedOn: baseState.lastUpdatedOn });

    vi.advanceTimersByTime(2);
    await expect(inRequestScope(session, async () => await getProtectedApplicationState(args))).resolves.toMatchObject({ lastUpdatedOn: baseState.lastUpdatedOn });

    vi.advanceTimersByTime(1_320_001);
    await expect(inRequestScope(session, async () => await getProtectedApplicationState(args))).rejects.toThrow();
    await expect(getSessionStorage(session).protectedApplication.find(protectedFlowKey)).resolves.toEqual(Option.none());
    expect(countApplicationStateOutcome).toHaveBeenCalledExactlyOnceWith('protected', 'missing');
  });

  it('counts state missing from storage', async () => {
    const session = mock<Session>({ id: 'session' });

    await expect(inRequestScope(session, async () => await getProtectedApplicationState({ params: { id: 'flow', lang: 'en' } }))).rejects.toThrow();
    expect(countApplicationStateOutcome).toHaveBeenCalledExactlyOnceWith('protected', 'missing');
  });

  it('expires submitted state at SESSION_EXPIRES_SECONDS after submittedOn even across sliding reads', async () => {
    const session = mock<Session>({ id: 'session' });
    const submittedState: ProtectedApplicationState = {
      ...baseState,
      typeOfApplication: 'adult',
      submissionInfo: { confirmationCode: '1234567890123', submittedOn: '2026-07-01T12:00:00Z' },
    };
    await getSessionStorage(session).protectedApplication.set(protectedFlowKey, submittedState);
    const args = { params: { id: 'flow', lang: 'en' } };
    const confirmationUrl = 'https://localhost/en/protected/application/flow/intake/adult/confirmation';

    vi.advanceTimersByTime(1_199_999);
    await expect(inRequestScope(session, async () => await getProtectedApplicationState(args), confirmationUrl)).resolves.toMatchObject({
      submissionInfo: submittedState.submissionInfo,
    });

    vi.advanceTimersByTime(1);
    await expect(inRequestScope(session, async () => await getProtectedApplicationState(args), confirmationUrl)).rejects.toMatchObject({
      status: 302,
    });
    await expect(getSessionStorage(session).protectedApplication.find(protectedFlowKey)).resolves.toEqual(Option.none());
    expect(countApplicationStateOutcome).toHaveBeenCalledExactlyOnceWith('protected', 'expired');
  });

  it('reads, updates, and clears only the current request session', async () => {
    const firstSession = mock<Session>({ id: 'first-session' });
    const secondSession = mock<Session>({ id: 'second-session' });
    const firstStore = getSessionStorage(firstSession).protectedApplication;
    const secondStore = getSessionStorage(secondSession).protectedApplication;
    const children = [{ id: 'first-child' }, { id: 'second-child' }];
    const secondState = { ...baseState, children, email: 'second@example.test' };
    const params = { id: 'flow', lang: 'en' };

    await firstStore.set(protectedFlowKey, { ...baseState, children, email: 'first@example.test' });
    await secondStore.set(protectedFlowKey, secondState);

    await inRequestScope(firstSession, async () => {
      await expect(getProtectedApplicationState({ params })).resolves.toMatchObject({ email: 'first@example.test' });
      await expect(getProtectedSingleChildState({ params: { ...params, childId: 'first-child' } })).resolves.toMatchObject({ id: 'first-child', childNumber: 1, isNew: true });
      await expect(removeProtectedChildState({ params, childId: 'first-child' })).resolves.toMatchObject({ removedIndex: 0, childNumber: 1 });
      await expect(saveProtectedApplicationState({ params, state: { email: 'updated@example.test' } })).resolves.toMatchObject({ email: 'updated@example.test', children: [{ id: 'second-child' }] });
      await clearProtectedApplicationState({ params });
    });

    await expect(firstStore.find(protectedFlowKey)).resolves.toEqual(Option.none());
    await expect(secondStore.find(protectedFlowKey)).resolves.toEqual(Option.some(secondState));
  });
});

describe('successful submission persistence within TTL buffer', () => {
  const submissionInfo = {
    confirmationCode: 'confirmation-code',
    submittedOn: '2026-07-01T12:00:00Z',
  };

  it('saves public submission information during the TTL offset window past SESSION_EXPIRES_SECONDS', async () => {
    const state = {
      id: 'flow',
      channelCode: 'public',
      context: 'intake',
      lastUpdatedOn: '2026-07-01T12:00:00.000Z',
      applicationYear: { applicationYearId: '1', taxYear: '2025', dependentEligibilityEndDate: '2026-06-30' },
      children: [],
    } as PublicApplicationState;
    const session = mock<Session>({ id: 'session' });
    const flowKey = new PublicApplicationStorageKey({ flowId: 'flow' });
    await getSessionStorage(session).publicApplication.set(flowKey, state);
    vi.advanceTimersByTime(1_210_000);

    const result = await inRequestScope(session, async () => await savePublicApplicationState({ params: { id: 'flow', lang: 'en' }, state: { submissionInfo } }));

    expect(result.submissionInfo).toEqual(submissionInfo);
    expect(Option.getOrUndefined(await getSessionStorage(session).publicApplication.find(flowKey))).toMatchObject({ submissionInfo });
  });

  it('saves protected submission information during the TTL offset window past SESSION_EXPIRES_SECONDS', async () => {
    const state = {
      id: 'flow',
      channelCode: 'protected',
      context: 'intake',
      lastUpdatedOn: '2026-07-01T12:00:00.000Z',
      applicationYear: { applicationYearId: '1', taxYear: '2025', dependentEligibilityEndDate: '2026-06-30' },
      children: [],
    } as ProtectedApplicationState;
    const session = mock<Session>({ id: 'session' });
    const flowKey = new ProtectedApplicationStorageKey({ flowId: 'flow' });
    await getSessionStorage(session).protectedApplication.set(flowKey, state);
    vi.advanceTimersByTime(1_210_000);

    const result = await inRequestScope(session, async () => await saveProtectedApplicationState({ params: { id: 'flow', lang: 'en' }, state: { submissionInfo } }));

    expect(result.submissionInfo).toEqual(submissionInfo);
    expect(Option.getOrUndefined(await getSessionStorage(session).protectedApplication.find(flowKey))).toMatchObject({ submissionInfo });
  });
});
