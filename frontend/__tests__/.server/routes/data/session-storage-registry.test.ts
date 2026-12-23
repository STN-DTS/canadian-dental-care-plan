import { Option } from 'effect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { cacheKey } from '~/.server/caching/cache';
import type { JsonValue } from '~/.server/data/store/store';
import { createStore } from '~/.server/data/store/store-factory';
import type { AppealUploadEligibilityDto, ApplicantDto, ClientApplicationDto, ClientEligibilityDto, EvidentiaryDocumentDto, LetterDto, ProgramApplicantDto } from '~/.server/domain/dtos';
import type { ProfileEmailAddressFlowState } from '~/.server/routes/data/profile-email-address-flow-state';
import { SessionStorageConfig } from '~/.server/routes/data/session-storage-config';
import {
  AppealUploadEligibilityStorageKey,
  ClientApplicationStorageKey,
  ClientEligibilityStorageKey,
  DocumentUploadStorageKey,
  ProtectedApplicationStorageKey,
  PublicApplicationStorageKey,
  StatusStorageKey,
} from '~/.server/routes/data/session-storage-keys';
import { SessionStorageRegistry } from '~/.server/routes/data/session-storage-registry';
import type { DocumentUploadState } from '~/.server/routes/helpers/document-upload-route-helpers';
import type { ProtectedApplicationState } from '~/.server/routes/helpers/protected-application-route-helpers';
import type { PublicApplicationState } from '~/.server/routes/helpers/public-application-route-helpers';
import type { StatusState } from '~/.server/routes/helpers/status-route-helpers';
import { getEnv } from '~/.server/utils/env-utils';
import type { ServerEnv } from '~/.server/utils/env-utils';
import { deleteSingleton } from '~/.server/utils/instance-registry';
import type { Session } from '~/.server/web/session';

vi.mock(import('~/.server/utils/env-utils'), () => ({ getEnv: vi.fn() }));

describe('SessionStorageRegistry', () => {
  const env = {
    SESSION_STORAGE_TYPE: 'memory',
    SESSION_KEY_PREFIX: 'SESSION:',
    SESSION_EXPIRES_SECONDS: 60,
    SESSION_STORAGE_TTL_OFFSET_SECONDS: 10,
    SESSION_STORAGE_MEMORY_MAX_SIZE: 1000,
    SESSION_STORAGE_CACHE_TTL_SECONDS: 30,
    SESSION_STORAGE_APPEAL_UPLOAD_ELIGIBILITY_TTL_SECONDS: undefined,
    SESSION_STORAGE_APPLICANT_TTL_SECONDS: undefined,
    SESSION_STORAGE_CLIENT_APPLICATION_TTL_SECONDS: undefined,
    SESSION_STORAGE_CLIENT_ELIGIBILITY_TTL_SECONDS: undefined,
    SESSION_STORAGE_EVIDENTIARY_DOCUMENTS_TTL_SECONDS: undefined,
    SESSION_STORAGE_LETTERS_TTL_SECONDS: undefined,
    SESSION_STORAGE_PROGRAM_APPLICANT_TTL_SECONDS: undefined,
  } as const;

  beforeEach(() => {
    deleteSingleton('sessionStore');
    deleteSingleton('stores');
    vi.mocked(getEnv).mockReturnValue(mock<ServerEnv>(env));
  });

  afterEach(() => {
    deleteSingleton('sessionStore');
    deleteSingleton('stores');
  });

  it('stores every namespace under a SESSION:<sid>:STATE:<namespace> hash field and deletes them all with the session', async () => {
    const registry = new SessionStorageRegistry(new SessionStorageConfig(env));
    const store = createStore<JsonValue>('SESSION', { backend: 'memory', ttlSeconds: 73, maxSize: 1000 });
    const session = mock<Session>({ id: 'sid' });
    const storages = registry.forSession(session);
    const otherStorages = registry.forSession(mock<Session>({ id: 'other-sid' }));

    await storages.appealUploadEligibility.set(new AppealUploadEligibilityStorageKey({ clientNumber: 'client-key' }), {} as AppealUploadEligibilityDto);
    await storages.applicant.set({} as ApplicantDto);
    await storages.clientApplication.set({} as ClientApplicationDto, new ClientApplicationStorageKey({ applicationYearId: 'year' }));
    await storages.clientEligibility.set(new ClientEligibilityStorageKey({ clientNumbers: 'client-key' }), [] as ClientEligibilityDto[]);
    await storages.documentUpload.set(new DocumentUploadStorageKey({ flowId: 'flow' }), {} as DocumentUploadState);
    await storages.evidentiaryDocuments.set([] as EvidentiaryDocumentDto[]);
    await storages.letters.set([] as LetterDto[]);
    await storages.profileEmailAddressFlow.set({} as ProfileEmailAddressFlowState);
    await storages.programApplicant.set({} as ProgramApplicantDto);
    await storages.protectedApplication.set(new ProtectedApplicationStorageKey({ flowId: 'flow' }), {} as ProtectedApplicationState);
    await storages.publicApplication.set(new PublicApplicationStorageKey({ flowId: 'flow' }), {} as PublicApplicationState);
    await storages.status.set(new StatusStorageKey({ flowId: 'flow' }), {} as StatusState);
    await otherStorages.publicApplication.set(new PublicApplicationStorageKey({ flowId: 'flow' }), {} as PublicApplicationState);

    const entries = [
      ['sid:STATE:APPEAL_UPLOAD_ELIGIBILITY', cacheKey('client-key')],
      ['sid:STATE:APPLICANT', 'current'],
      ['sid:STATE:CLIENT_APPLICATION', 'year'],
      ['sid:STATE:CLIENT_ELIGIBILITY', cacheKey('client-key')],
      ['sid:STATE:DOCUMENT_UPLOAD', 'flow'],
      ['sid:STATE:EVIDENTIARY_DOCUMENTS', 'current'],
      ['sid:STATE:LETTERS', 'current'],
      ['sid:STATE:PROFILE_EMAIL_ADDRESS', 'current'],
      ['sid:STATE:PROGRAM_APPLICANT', 'current'],
      ['sid:STATE:PROTECTED_APPLICATION', 'flow'],
      ['sid:STATE:PUBLIC_APPLICATION', 'flow'],
      ['sid:STATE:STATUS', 'flow'],
    ] as const;
    const findAll = async () => await Promise.all(entries.map(async ([key, field]) => Option.isSome(await store.scope(key).find(field))));
    await expect(findAll()).resolves.toEqual(entries.map(() => true));

    await registry.delete('sid');

    await expect(findAll()).resolves.toEqual(entries.map(() => false));
    await expect(store.scope('sid:STATE:PUBLIC_APPLICATION').find('flow')).resolves.toEqual(Option.none());
    await expect(store.scope('other-sid:STATE:PUBLIC_APPLICATION').find('flow')).resolves.toEqual(Option.some({}));
  });

  it('does not write when session initialization fails', async () => {
    const registry = new SessionStorageRegistry(new SessionStorageConfig(env));
    const session = mock<Session>({ id: 'sid' });
    session.initialize.mockImplementation(() => {
      throw new Error('Session initialization failed');
    });
    const storages = registry.forSession(session);

    const statusKey = new StatusStorageKey({ flowId: 'flow' });

    await expect(storages.applicant.set({} as ApplicantDto)).rejects.toThrow('Session initialization failed');
    await expect(storages.clientApplication.set({} as ClientApplicationDto)).rejects.toThrow('Session initialization failed');
    await expect(storages.status.set(statusKey, {} as StatusState)).rejects.toThrow('Session initialization failed');

    expect(session.initialize).toHaveBeenCalledTimes(3);
    await expect(storages.applicant.find()).resolves.toEqual(Option.none());
    await expect(storages.clientApplication.find()).resolves.toEqual(Option.none());
    await expect(storages.status.find(statusKey)).resolves.toEqual(Option.none());
  });

  it('uses the current session ID when a bound store is reused', async () => {
    const registry = new SessionStorageRegistry(new SessionStorageConfig(env));
    const session = mock<Session>({ id: 'first-session' });
    const status = registry.forSession(session).status;
    const state = { id: 'first' } as StatusState;
    const statusKey = new StatusStorageKey({ flowId: 'flow' });

    await status.set(statusKey, state);
    session.id = 'second-session';
    await expect(status.find(statusKey)).resolves.toEqual(Option.none());
    await status.set(statusKey, { id: 'second' } as StatusState);
    session.id = 'first-session';
    await expect(status.find(statusKey)).resolves.toEqual(Option.some(state));
  });

  it('extends sliding namespaces on touch while fixed-TTL namespaces keep their expiry', async () => {
    vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z').epochMilliseconds });
    const registry = new SessionStorageRegistry(new SessionStorageConfig(env));
    const session = mock<Session>({ id: 'sid' });
    const storages = registry.forSession(session);
    const statusKey = new StatusStorageKey({ flowId: 'flow' });

    await storages.applicant.set({} as ApplicantDto);
    await storages.profileEmailAddressFlow.set({} as ProfileEmailAddressFlowState);
    await storages.status.set(statusKey, {} as StatusState);

    vi.advanceTimersByTime(60_000);
    await registry.touch('sid');
    vi.advanceTimersByTime(20_000);

    await expect(storages.applicant.find()).resolves.toEqual(Option.none());
    await expect(storages.profileEmailAddressFlow.find()).resolves.toEqual(Option.some({}));
    await expect(storages.status.find(statusKey)).resolves.toEqual(Option.some({}));
  });

  it('clears all keys in a keyed namespace for the current session only', async () => {
    const registry = new SessionStorageRegistry(new SessionStorageConfig(env));
    const storages = registry.forSession(mock<Session>({ id: 'sid' }));
    const otherStorages = registry.forSession(mock<Session>({ id: 'other-sid' }));
    const keyA = new ClientEligibilityStorageKey({ clientNumbers: 'client-a' });
    const keyB = new ClientEligibilityStorageKey({ clientNumbers: 'client-b' });

    await storages.clientEligibility.set(keyA, [] as ClientEligibilityDto[]);
    await storages.clientEligibility.set(keyB, [] as ClientEligibilityDto[]);
    await otherStorages.clientEligibility.set(keyA, [] as ClientEligibilityDto[]);

    await storages.clientEligibility.clear();

    await expect(storages.clientEligibility.find(keyA)).resolves.toEqual(Option.none());
    await expect(storages.clientEligibility.find(keyB)).resolves.toEqual(Option.none());
    await expect(otherStorages.clientEligibility.find(keyA)).resolves.toEqual(Option.some([]));
  });

  it('hashes normalized client eligibility keys via ClientEligibilityStorageKey', async () => {
    const registry = new SessionStorageRegistry(new SessionStorageConfig(env));
    const store = createStore<JsonValue>('SESSION', { backend: 'memory', ttlSeconds: 73, maxSize: 1000 });
    const storages = registry.forSession(mock<Session>({ id: 'sid' }));

    await storages.clientEligibility.set(new ClientEligibilityStorageKey({ clientNumbers: ['222', '111', '222'] }), [] as ClientEligibilityDto[]);

    await expect(storages.clientEligibility.find(new ClientEligibilityStorageKey({ clientNumbers: ['111', '222'] }))).resolves.toEqual(Option.some([]));
    await expect(storages.clientEligibility.find(new ClientEligibilityStorageKey({ clientNumbers: '111' }))).resolves.toEqual(Option.none());
    await expect(store.scope('sid:STATE:CLIENT_ELIGIBILITY').find('111')).resolves.toEqual(Option.none());
    await expect(store.scope('sid:STATE:CLIENT_ELIGIBILITY').find(cacheKey(['111', '222']))).resolves.toEqual(Option.some([]));
  });

  it('uses originalId as storageId for reads and writes after rotation while keeping sessionId as the active Express SID', async () => {
    const registry = new SessionStorageRegistry(new SessionStorageConfig(env));
    const store = createStore<JsonValue>('SESSION', { backend: 'memory', ttlSeconds: 73, maxSize: 1000 });
    const originalSession = mock<Session>({ id: 'original-sid' });
    originalSession.find.mockReturnValue(Option.none());
    const rotatedSession = mock<Session>({ id: 'rotated-sid' });
    rotatedSession.find.mockImplementation(((key: string) => (key === 'originalId' ? Option.some('original-sid') : Option.none())) as Session['find']);

    const statusKey = new StatusStorageKey({ flowId: 'status-1' });
    const initialState = { id: 'status-1' } as StatusState;
    const updatedState = { id: 'status-1-updated' } as StatusState;
    const applicant = { id: 'applicant-1' } as unknown as ApplicantDto;

    await registry.forSession(originalSession).status.set(statusKey, initialState);

    const rotatedStorages = registry.forSession(rotatedSession);
    expect(rotatedStorages.sessionId).toBe('rotated-sid');
    expect(rotatedStorages.storageId).toBe('original-sid');
    expect(rotatedStorages.status.sessionId).toBe('rotated-sid');
    expect(rotatedStorages.status.storageId).toBe('original-sid');
    expect(rotatedStorages.applicant.sessionId).toBe('rotated-sid');
    expect(rotatedStorages.applicant.storageId).toBe('original-sid');
    expect(rotatedStorages.clientApplication.sessionId).toBe('rotated-sid');
    expect(rotatedStorages.clientApplication.storageId).toBe('original-sid');
    await expect(rotatedStorages.status.find(statusKey)).resolves.toEqual(Option.some(initialState));

    // Writes through the rotated session must land under originalId, not rotated-sid.
    await rotatedStorages.status.set(statusKey, updatedState);
    await rotatedStorages.applicant.set(applicant);

    await expect(registry.forSession(originalSession).status.find(statusKey)).resolves.toEqual(Option.some(updatedState));
    await expect(registry.forSession(originalSession).applicant.find()).resolves.toEqual(Option.some(applicant));
    await expect(store.scope('rotated-sid:STATE:STATUS').find('status-1')).resolves.toEqual(Option.none());
    await expect(store.scope('rotated-sid:STATE:APPLICANT').find('current')).resolves.toEqual(Option.none());

    await registry.delete('original-sid');
    await expect(registry.forSession(originalSession).status.find(statusKey)).resolves.toEqual(Option.none());
    await expect(registry.forSession(originalSession).applicant.find()).resolves.toEqual(Option.none());
  });

  it('applies SESSION_STORAGE_CACHE_TTL_SECONDS to all fixed namespaces and honors per-namespace overrides', () => {
    const defaultConfig = new SessionStorageConfig(env);

    expect(defaultConfig.appealUploadEligibility).toEqual({ storageType: 'fixed', ttlSeconds: 30 });
    expect(defaultConfig.applicant).toEqual({ storageType: 'fixed', fixedKey: 'current', ttlSeconds: 30 });
    expect(defaultConfig.clientApplication).toEqual({ storageType: 'fixed', ttlSeconds: 30 });
    expect(defaultConfig.clientEligibility).toEqual({ storageType: 'fixed', ttlSeconds: 30 });
    expect(defaultConfig.evidentiaryDocuments).toEqual({ storageType: 'fixed', fixedKey: 'current', ttlSeconds: 30 });
    expect(defaultConfig.letters).toEqual({ storageType: 'fixed', fixedKey: 'current', ttlSeconds: 30 });
    expect(defaultConfig.programApplicant).toEqual({ storageType: 'fixed', fixedKey: 'current', ttlSeconds: 30 });

    const overriddenConfig = new SessionStorageConfig({
      ...env,
      SESSION_STORAGE_APPEAL_UPLOAD_ELIGIBILITY_TTL_SECONDS: 15,
      SESSION_STORAGE_LETTERS_TTL_SECONDS: 120,
    });

    expect(overriddenConfig.appealUploadEligibility).toEqual({ storageType: 'fixed', ttlSeconds: 15 });
    expect(overriddenConfig.letters).toEqual({ storageType: 'fixed', fixedKey: 'current', ttlSeconds: 120 });
    expect(overriddenConfig.clientApplication).toEqual({ storageType: 'fixed', ttlSeconds: 30 });
  });

  it('uses originalId as storageId for reads and writes after rotation while keeping sessionId as the active Express SID', async () => {
    const registry = new SessionStorageRegistry(new SessionStorageConfig(env));
    const originalSession = mock<Session>({ id: 'original-sid' });
    originalSession.find.mockReturnValue(Option.none());
    const rotatedSession = mock<Session>({ id: 'rotated-sid' });
    rotatedSession.find.mockImplementation(((key: string) => (key === 'originalId' ? Option.some('original-sid') : Option.none())) as Session['find']);

    const statusKey = new StatusStorageKey({ flowId: 'status-1' });
    const initialState = { id: 'status-1' } as StatusState;
    const updatedState = { id: 'status-1-updated' } as StatusState;
    const applicant = { id: 'applicant-1' } as unknown as ApplicantDto;

    await registry.forSession(originalSession).status.set(statusKey, initialState);

    const rotatedStorages = registry.forSession(rotatedSession);
    expect(rotatedStorages.sessionId).toBe('rotated-sid');
    expect(rotatedStorages.storageId).toBe('original-sid');
    expect(rotatedStorages.status.sessionId).toBe('rotated-sid');
    expect(rotatedStorages.status.storageId).toBe('original-sid');
    expect(rotatedStorages.applicant.sessionId).toBe('rotated-sid');
    expect(rotatedStorages.applicant.storageId).toBe('original-sid');
    expect(rotatedStorages.clientApplication.sessionId).toBe('rotated-sid');
    expect(rotatedStorages.clientApplication.storageId).toBe('original-sid');
    await expect(rotatedStorages.status.find(statusKey)).resolves.toEqual(Option.some(initialState));

    await rotatedStorages.status.set(statusKey, updatedState);
    await rotatedStorages.applicant.set(applicant);

    await expect(registry.forSession(originalSession).status.find(statusKey)).resolves.toEqual(Option.some(updatedState));
    await expect(registry.forSession(originalSession).applicant.find()).resolves.toEqual(Option.some(applicant));
  });
});
