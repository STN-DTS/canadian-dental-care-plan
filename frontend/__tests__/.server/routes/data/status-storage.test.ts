import { Option } from 'effect';
import type { ReadonlyDeep } from 'type-fest';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { SessionStorageConfig } from '~/.server/routes/data/session-storage-config';
import { StatusStorageKey } from '~/.server/routes/data/session-storage-keys';
import { SessionStorageRegistry } from '~/.server/routes/data/session-storage-registry';
import type { StatusState } from '~/.server/routes/helpers/status-route-helpers';
import { getEnv } from '~/.server/utils/env-utils';
import type { ServerEnv } from '~/.server/utils/env-utils';
import { deleteSingleton } from '~/.server/utils/instance-registry';
import type { Session } from '~/.server/web/session';

vi.mock(import('~/.server/utils/env-utils'), () => ({ getEnv: vi.fn() }));

function createStorage(session: Session) {
  return new SessionStorageRegistry(new SessionStorageConfig(getEnv())).forSession(session).status;
}

describe('status-storage', () => {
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
      }),
    );
  });

  afterEach(() => {
    deleteSingleton('sessionStore');
    deleteSingleton('stores');
  });

  it('stores, reads, and deletes state scoped to the session', async () => {
    const session = mock<Session>({ id: 'session-a' });
    const state: StatusState = { id: 'flow-1', statusCheckResult: { statusId: 'status-1' } };
    const key = new StatusStorageKey({ flowId: 'flow-1' });

    await createStorage(session).set(key, state);
    expect(session.initialize).toHaveBeenCalledOnce();
    const found = await createStorage(session).find(key);
    expectTypeOf(found).toEqualTypeOf<Option.Option<ReadonlyDeep<StatusState>>>();
    expect(found).toEqual(Option.some(state));
    expect(Reflect.set(Option.getOrThrow(found).statusCheckResult, 'statusId', 'changed')).toBe(false);

    await createStorage(session).delete(key);
    await expect(createStorage(session).find(key)).resolves.toEqual(Option.none());
  });

  it('cleans up stored entries when session storage is deleted', async () => {
    const session = mock<Session>({ id: 'session-a' });
    const state: StatusState = { id: 'flow-1', statusCheckResult: { statusId: 'status-1' } };
    const key = new StatusStorageKey({ flowId: 'flow-1' });

    await createStorage(session).set(key, state);
    await new SessionStorageRegistry(new SessionStorageConfig(getEnv())).delete(session.id);

    await expect(createStorage(session).find(key)).resolves.toEqual(Option.none());
  });
});
