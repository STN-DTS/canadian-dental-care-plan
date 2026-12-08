import { Option } from 'effect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { JsonValue } from '~/.server/data/store/store';
import { createStore } from '~/.server/data/store/store-factory';
import type { ApplicantDto, ClientApplicationDto, EvidentiaryDocumentDto, LetterDto, ProgramApplicantDto } from '~/.server/domain/dtos';
import { SessionStorageRegistry, createSessionStorageConfigs } from '~/.server/routes/data/session-storage-registry';
import type { ProfileEmailAddressFlowState } from '~/.server/routes/data/session-storage-registry';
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
    SESSION_STORAGE_CLIENT_APPLICATION_TTL_SECONDS: 30,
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
    const registry = new SessionStorageRegistry(createSessionStorageConfigs(env));
    const store = createStore<JsonValue>('SESSION', { backend: 'memory', ttlSeconds: 73, maxSize: 1000 });
    const storages = registry.forSession(mock<Session>({ id: 'sid' }));
    const otherStorages = registry.forSession(mock<Session>({ id: 'other-sid' }));

    await storages.applicant.set({} as ApplicantDto);
    await storages.clientApplication.set({} as ClientApplicationDto, 'year');
    await storages.documentUpload.set('flow', {} as DocumentUploadState);
    await storages.evidentiaryDocuments.set([] as EvidentiaryDocumentDto[]);
    await storages.letters.set([] as LetterDto[]);
    await storages.profileEmailAddressFlow.set({} as ProfileEmailAddressFlowState);
    await storages.programApplicant.set({} as ProgramApplicantDto);
    await storages.protectedApplication.set('flow', {} as ProtectedApplicationState);
    await storages.publicApplication.set('flow', {} as PublicApplicationState);
    await storages.status.set('flow', {} as StatusState);
    await otherStorages.publicApplication.set('flow', {} as PublicApplicationState);

    const entries = [
      ['sid:STATE:APPLICANT', 'current'],
      ['sid:STATE:CLIENT_APPLICATION', 'year'],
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
    const registry = new SessionStorageRegistry(createSessionStorageConfigs(env));
    const session = mock<Session>({ id: 'sid' });
    session.initialize.mockImplementation(() => {
      throw new Error('Session initialization failed');
    });
    const storages = registry.forSession(session);

    await expect(storages.applicant.set({} as ApplicantDto)).rejects.toThrow('Session initialization failed');
    await expect(storages.clientApplication.set({} as ClientApplicationDto)).rejects.toThrow('Session initialization failed');
    await expect(storages.status.set('flow', {} as StatusState)).rejects.toThrow('Session initialization failed');

    expect(session.initialize).toHaveBeenCalledTimes(3);
    await expect(storages.applicant.find()).resolves.toEqual(Option.none());
    await expect(storages.clientApplication.find()).resolves.toEqual(Option.none());
    await expect(storages.status.find('flow')).resolves.toEqual(Option.none());
  });

  it('uses the current session ID when a bound store is reused', async () => {
    const registry = new SessionStorageRegistry(createSessionStorageConfigs(env));
    const session = mock<Session>({ id: 'first-session' });
    const status = registry.forSession(session).status;
    const state = { id: 'first' } as StatusState;

    await status.set('flow', state);
    session.id = 'second-session';
    await expect(status.find('flow')).resolves.toEqual(Option.none());
    await status.set('flow', { id: 'second' } as StatusState);
    session.id = 'first-session';
    await expect(status.find('flow')).resolves.toEqual(Option.some(state));
  });

  it('extends sliding namespaces on touch while fixed-TTL namespaces keep their expiry', async () => {
    vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z').epochMilliseconds });
    const registry = new SessionStorageRegistry(createSessionStorageConfigs(env));
    const storages = registry.forSession(mock<Session>({ id: 'sid' }));

    await storages.applicant.set({} as ApplicantDto);
    await storages.profileEmailAddressFlow.set({} as ProfileEmailAddressFlowState);
    await storages.status.set('flow', {} as StatusState);

    vi.advanceTimersByTime(60_000);
    await registry.touch('sid');
    vi.advanceTimersByTime(20_000);

    await expect(storages.applicant.find()).resolves.toEqual(Option.none());
    await expect(storages.profileEmailAddressFlow.find()).resolves.toEqual(Option.some({}));
    await expect(storages.status.find('flow')).resolves.toEqual(Option.some({}));
  });

  it('uses originalId as storageId for reads and writes after rotation while keeping sessionId as the active Express SID', async () => {
    const registry = new SessionStorageRegistry(createSessionStorageConfigs(env));
    const originalSession = mock<Session>({ id: 'original-sid' });
    originalSession.find.mockReturnValue(Option.none());
    const rotatedSession = mock<Session>({ id: 'rotated-sid' });
    rotatedSession.find.mockImplementation(((key: string) => (key === 'originalId' ? Option.some('original-sid') : Option.none())) as Session['find']);

    const initialState = { id: 'status-1' } as StatusState;
    const updatedState = { id: 'status-1-updated' } as StatusState;
    const applicant = { id: 'applicant-1' } as unknown as ApplicantDto;

    await registry.forSession(originalSession).status.set('status-1', initialState);

    const rotatedStorages = registry.forSession(rotatedSession);
    expect(rotatedStorages.sessionId).toBe('rotated-sid');
    expect(rotatedStorages.storageId).toBe('original-sid');
    expect(rotatedStorages.status.sessionId).toBe('rotated-sid');
    expect(rotatedStorages.status.storageId).toBe('original-sid');
    expect(rotatedStorages.applicant.sessionId).toBe('rotated-sid');
    expect(rotatedStorages.applicant.storageId).toBe('original-sid');
    expect(rotatedStorages.clientApplication.sessionId).toBe('rotated-sid');
    expect(rotatedStorages.clientApplication.storageId).toBe('original-sid');
    await expect(rotatedStorages.status.find('status-1')).resolves.toEqual(Option.some(initialState));

    await rotatedStorages.status.set('status-1', updatedState);
    await rotatedStorages.applicant.set(applicant);

    await expect(registry.forSession(originalSession).status.find('status-1')).resolves.toEqual(Option.some(updatedState));
    await expect(registry.forSession(originalSession).applicant.find()).resolves.toEqual(Option.some(applicant));
  });
});
