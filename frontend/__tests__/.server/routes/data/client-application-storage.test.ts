import { Option } from 'effect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { ClientApplicationDto } from '~/.server/domain/dtos';
import { SessionStorageConfig } from '~/.server/routes/data/session-storage-config';
import { ClientApplicationStorageKey } from '~/.server/routes/data/session-storage-keys';
import { SessionStorageRegistry } from '~/.server/routes/data/session-storage-registry';
import { getEnv } from '~/.server/utils/env-utils';
import type { ServerEnv } from '~/.server/utils/env-utils';
import { deleteSingleton } from '~/.server/utils/instance-registry';
import type { Session } from '~/.server/web/session';

vi.mock(import('~/.server/utils/env-utils'), () => ({ getEnv: vi.fn() }));

function createStorage(session: Session) {
  return new SessionStorageRegistry(new SessionStorageConfig(getEnv())).forSession(session).clientApplication;
}

describe('client-application-storage', () => {
  const clientApplication = { applicantInformation: { clientId: 'client-1', clientNumber: '123456' } } as ClientApplicationDto;

  beforeEach(() => {
    deleteSingleton('sessionStore');
    deleteSingleton('stores');
    vi.mocked(getEnv).mockReturnValue(
      mock<ServerEnv>({
        SESSION_STORAGE_TYPE: 'memory',
        SESSION_KEY_PREFIX: 'SESSION:',
        SESSION_EXPIRES_SECONDS: 1200,
        SESSION_STORAGE_TTL_OFFSET_SECONDS: 300,
        SESSION_STORAGE_MEMORY_MAX_SIZE: 1000,
        SESSION_STORAGE_CACHE_TTL_SECONDS: 300,
        SESSION_STORAGE_CLIENT_APPLICATION_TTL_SECONDS: 300,
      }),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.useRealTimers();
    deleteSingleton('sessionStore');
    deleteSingleton('stores');
  });

  it('stores, reads, and deletes client applications keyed by optional applicationYearId', async () => {
    const session = mock<Session>({ id: 'session-a' });
    const yearSpecific = { applicantInformation: { clientId: 'client-2', clientNumber: '654321' } } as ClientApplicationDto;
    const year2026Key = new ClientApplicationStorageKey({ applicationYearId: 'year-2026' });

    await createStorage(session).set(clientApplication);
    await createStorage(session).set(yearSpecific, year2026Key);

    expect(session.initialize).toHaveBeenCalledTimes(2);
    await expect(createStorage(session).find()).resolves.toEqual(Option.some(clientApplication));
    await expect(createStorage(session).find(year2026Key)).resolves.toEqual(Option.some(yearSpecific));

    await createStorage(session).delete();
    await expect(createStorage(session).find()).resolves.toEqual(Option.none());
    await expect(createStorage(session).find(year2026Key)).resolves.toEqual(Option.some(yearSpecific));
  });

  it('treats an empty application year as a distinct key from the default', async () => {
    const storage = createStorage(mock<Session>({ id: 'session-a' }));
    const emptyYear = { applicantInformation: { clientId: 'client-2' } } as ClientApplicationDto;
    const emptyYearKey = new ClientApplicationStorageKey({ applicationYearId: '' });

    await storage.set(clientApplication);
    await storage.set(emptyYear, emptyYearKey);

    await expect(storage.find()).resolves.toEqual(Option.some(clientApplication));
    await expect(storage.find(emptyYearKey)).resolves.toEqual(Option.some(emptyYear));
    await storage.delete();
    await expect(storage.find(emptyYearKey)).resolves.toEqual(Option.some(emptyYear));
  });

  it('expires cached client applications after SESSION_STORAGE_CLIENT_APPLICATION_TTL_SECONDS', async () => {
    vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z').epochMilliseconds });
    const session = mock<Session>({ id: 'session-a' });

    await createStorage(session).set(clientApplication);
    await vi.advanceTimersByTimeAsync(299_999);
    await expect(createStorage(session).find()).resolves.toEqual(Option.some(clientApplication));

    await vi.advanceTimersByTimeAsync(2);
    await expect(createStorage(session).find()).resolves.toEqual(Option.none());
  });

  it('cleans up stored entries when session storage is deleted', async () => {
    const session = mock<Session>({ id: 'session-a' });

    await createStorage(session).set(clientApplication);
    await new SessionStorageRegistry(new SessionStorageConfig(getEnv())).delete(session.id);

    await expect(createStorage(session).find()).resolves.toEqual(Option.none());
  });
});
