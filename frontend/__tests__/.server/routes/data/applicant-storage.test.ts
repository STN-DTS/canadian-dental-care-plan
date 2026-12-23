import { Option } from 'effect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { ApplicantDto } from '~/.server/domain/dtos';
import { SessionStorageConfig } from '~/.server/routes/data/session-storage-config';
import { SessionStorageRegistry } from '~/.server/routes/data/session-storage-registry';
import { getEnv } from '~/.server/utils/env-utils';
import type { ServerEnv } from '~/.server/utils/env-utils';
import { deleteSingleton } from '~/.server/utils/instance-registry';
import type { Session } from '~/.server/web/session';

vi.mock(import('~/.server/utils/env-utils'), () => ({ getEnv: vi.fn() }));

function createStorage(session: Session) {
  return new SessionStorageRegistry(new SessionStorageConfig(getEnv())).forSession(session).applicant;
}

describe('applicant-storage', () => {
  beforeEach(() => {
    deleteSingleton('sessionStore');
    deleteSingleton('stores');
    vi.mocked(getEnv).mockReturnValue(
      mock<ServerEnv>({
        SESSION_STORAGE_TYPE: 'memory',
        SESSION_KEY_PREFIX: 'SESSION:',
        SESSION_EXPIRES_SECONDS: 60,
        SESSION_STORAGE_TTL_OFFSET_SECONDS: 10,
        SESSION_STORAGE_MEMORY_MAX_SIZE: 1000,
        SESSION_STORAGE_CACHE_TTL_SECONDS: 30,
        SESSION_STORAGE_APPLICANT_TTL_SECONDS: undefined,
      }),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.useRealTimers();
    deleteSingleton('sessionStore');
    deleteSingleton('stores');
  });

  it('does not extend TTL on reads for cached applicant data', async () => {
    vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z').epochMilliseconds });
    const session = mock<Session>({ id: 'session-a' });
    const applicant = { clientNumber: '123456' } as ApplicantDto;

    // Cache TTL is 30s (SESSION_STORAGE_CACHE_TTL_SECONDS).
    await createStorage(session).set(applicant);

    await vi.advanceTimersByTimeAsync(29_999);
    await expect(createStorage(session).find()).resolves.toEqual(Option.some(applicant));

    await vi.advanceTimersByTimeAsync(2);
    await expect(createStorage(session).find()).resolves.toEqual(Option.none());
  });

  it('stores, reads, and deletes applicant data scoped to the session', async () => {
    const session = mock<Session>({ id: 'session-a' });
    const applicant = { clientNumber: '123456' } as ApplicantDto;

    await createStorage(session).set(applicant);
    expect(session.initialize).toHaveBeenCalledOnce();
    await expect(createStorage(session).find()).resolves.toEqual(Option.some(applicant));

    await createStorage(session).delete();
    await expect(createStorage(session).find()).resolves.toEqual(Option.none());
  });

  it('cleans up stored entries when session storage is deleted', async () => {
    const session = mock<Session>({ id: 'session-a' });
    const applicant = { clientNumber: '123456' } as ApplicantDto;

    await createStorage(session).set(applicant);
    await new SessionStorageRegistry(new SessionStorageConfig(getEnv())).delete(session.id);

    await expect(createStorage(session).find()).resolves.toEqual(Option.none());
  });
});
