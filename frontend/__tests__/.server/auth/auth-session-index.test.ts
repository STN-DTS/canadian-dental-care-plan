import type { Store as ExpressSessionStore } from 'express-session';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { DefaultAuthSessionIndex, DefaultAuthSessionTerminator, MemoryAuthSessionIndexBackend, RedisAuthSessionIndexBackend } from '~/.server/auth/auth-session-index';
import type { AuthSessionTerminator } from '~/.server/auth/auth-session-index';
import type { RedisClient } from '~/.server/data/redis/redis-client';
import { MemoryStore } from '~/.server/data/store/store-memory';
import { RedisStore } from '~/.server/data/store/store-redis';
import { deleteSingleton, setSingleton } from '~/.server/utils/instance-registry';
import { ErrorCodes } from '~/errors/error-codes';

const defaultConfig = {
  SESSION_EXPIRES_SECONDS: 1200,
  SESSION_KEY_PREFIX: 'SESSION:',
  SESSION_STORAGE_MEMORY_MAX_SIZE: 1000,
  SESSION_STORAGE_TTL_OFFSET_SECONDS: 0,
};

function createMemoryIndex(overrides: { maxSize?: number; terminator?: AuthSessionTerminator } = {}) {
  const terminator = overrides.terminator ?? mock<AuthSessionTerminator>();

  if (!overrides.terminator) {
    vi.mocked(terminator.destroyExpressSession).mockResolvedValue(undefined);
    vi.mocked(terminator.deleteSessionStorage).mockResolvedValue(undefined);
  }

  const backend = new MemoryAuthSessionIndexBackend({ SESSION_STORAGE_MEMORY_MAX_SIZE: overrides.maxSize ?? 1000 });
  const jtiStore = new MemoryStore<boolean>({ maxSize: overrides.maxSize ?? 1000 });
  const index = new DefaultAuthSessionIndex(backend, jtiStore, terminator, defaultConfig);

  return { index, terminator };
}

describe('DefaultAuthSessionIndex', () => {
  afterEach(() => {
    deleteSingleton('expressSessionStore');
  });

  describe('memory backend', () => {
    it('indexes by sid and sub and destroys Express session plus feature storage on sid match', async () => {
      const { index, terminator } = createMemoryIndex();

      await index.registerSession({
        sessionId: 'sess-rotated-2',
        storageId: 'sess-original-1',
        sub: 'user-123',
        sid: 'sid-abc',
      });

      const result = await index.destroyMatchingSessions({ sid: 'sid-abc' });

      expect(result).toEqual({ destroyedSessionCount: 1, subjects: ['user-123'] });
      expect(terminator.destroyExpressSession).toHaveBeenCalledExactlyOnceWith('sess-rotated-2');
      expect(terminator.deleteSessionStorage).toHaveBeenCalledExactlyOnceWith('sess-original-1');

      // Subsequent lookup by sub is also empty because cleanup removed both buckets.
      await expect(index.destroyMatchingSessions({ sub: 'user-123' })).resolves.toEqual({ destroyedSessionCount: 0, subjects: [] });
    });

    it('preserves shared storageId when a stale sid is destroyed while a newer session for the same sub still owns it', async () => {
      const { index, terminator } = createMemoryIndex();

      await index.registerSession({ sessionId: 'sess-old-1', storageId: 'shared-storage-1', sub: 'user-123', sid: 'sid-old' });
      await index.registerSession({ sessionId: 'sess-new-2', storageId: 'shared-storage-1', sub: 'user-123', sid: 'sid-new' });

      const result = await index.destroyMatchingSessions({ sid: 'sid-old' });

      expect(result).toEqual({ destroyedSessionCount: 1, subjects: ['user-123'] });
      expect(terminator.destroyExpressSession).toHaveBeenCalledExactlyOnceWith('sess-old-1');
      expect(terminator.deleteSessionStorage).not.toHaveBeenCalled();

      // Destroying the remaining live session now deletes the shared storage too.
      await expect(index.destroyMatchingSessions({ sid: 'sid-new' })).resolves.toEqual({ destroyedSessionCount: 1, subjects: ['user-123'] });
      expect(terminator.deleteSessionStorage).toHaveBeenCalledExactlyOnceWith('shared-storage-1');
    });

    it('enforces sub match when both sid and sub are provided', async () => {
      const { index, terminator } = createMemoryIndex();

      await index.registerSession({ sessionId: 'sess-1', storageId: 'sess-1', sub: 'user-123', sid: 'sid-abc' });

      await expect(index.destroyMatchingSessions({ sid: 'sid-abc', sub: 'other-user' })).resolves.toEqual({ destroyedSessionCount: 0, subjects: [] });
      expect(terminator.destroyExpressSession).not.toHaveBeenCalled();

      await expect(index.destroyMatchingSessions({ sid: 'sid-abc', sub: 'user-123' })).resolves.toEqual({ destroyedSessionCount: 1, subjects: ['user-123'] });
      expect(terminator.destroyExpressSession).toHaveBeenCalledExactlyOnceWith('sess-1');
    });

    it('destroys all active sessions for sub when only sub is provided', async () => {
      const { index, terminator } = createMemoryIndex();

      await index.registerSession({ sessionId: 'sess-1', storageId: 'sess-1', sub: 'user-123', sid: 'sid-1' });
      await index.registerSession({ sessionId: 'sess-2', storageId: 'sess-2', sub: 'user-123', sid: 'sid-2' });
      await index.registerSession({ sessionId: 'sess-other', storageId: 'sess-other', sub: 'user-999', sid: 'sid-other' });

      const result = await index.destroyMatchingSessions({ sub: 'user-123' });

      expect(result).toEqual({ destroyedSessionCount: 2, subjects: ['user-123'] });
      expect(terminator.destroyExpressSession).toHaveBeenCalledWith('sess-1');
      expect(terminator.destroyExpressSession).toHaveBeenCalledWith('sess-2');
      expect(terminator.destroyExpressSession).not.toHaveBeenCalledWith('sess-other');

      // Other user remains intact.
      await expect(index.destroyMatchingSessions({ sid: 'sid-other' })).resolves.toEqual({ destroyedSessionCount: 1, subjects: ['user-999'] });
    });

    it('removes session entries on unregisterSession', async () => {
      const { index } = createMemoryIndex();

      await index.registerSession({ sessionId: 'sess-1', storageId: 'sess-1', sub: 'user-123', sid: 'sid-1' });
      await index.unregisterSession({ sessionId: 'sess-1', sub: 'user-123', sid: 'sid-1' });

      await expect(index.destroyMatchingSessions({ sid: 'sid-1' })).resolves.toEqual({ destroyedSessionCount: 0, subjects: [] });
      await expect(index.destroyMatchingSessions({ sub: 'user-123' })).resolves.toEqual({ destroyedSessionCount: 0, subjects: [] });
    });

    it('rotates sid in place via rotateSessionSid without removing the sub entry', async () => {
      const { index, terminator } = createMemoryIndex();

      await index.registerSession({ sessionId: 'sess-1', storageId: 'sess-1', sub: 'user-123', sid: 'sid-old' });
      await index.rotateSessionSid({ sessionId: 'sess-1', storageId: 'sess-1', sub: 'user-123', sid: 'sid-new', previousSid: 'sid-old' });

      await expect(index.destroyMatchingSessions({ sid: 'sid-old' })).resolves.toEqual({ destroyedSessionCount: 0, subjects: [] });
      await expect(index.destroyMatchingSessions({ sub: 'user-123' })).resolves.toEqual({ destroyedSessionCount: 1, subjects: ['user-123'] });
      expect(terminator.destroyExpressSession).toHaveBeenCalledExactlyOnceWith('sess-1');
    });

    it('keeps failed session indexed and rejects when teardown fails partially', async () => {
      const terminator = mock<AuthSessionTerminator>();
      terminator.deleteSessionStorage.mockResolvedValue(undefined);
      terminator.destroyExpressSession.mockImplementation(async (sessionId: string) => {
        await Promise.resolve();

        if (sessionId === 'sess-2') {
          throw new Error('redis timeout');
        }
      });
      const { index } = createMemoryIndex({ terminator });

      await index.registerSession({ sessionId: 'sess-1', storageId: 'sess-1', sub: 'user-123', sid: 'sid-1' });
      await index.registerSession({ sessionId: 'sess-2', storageId: 'sess-2', sub: 'user-123', sid: 'sid-2' });

      await expect(index.destroyMatchingSessions({ sub: 'user-123' })).rejects.toThrow('redis timeout');

      // Retry after Redis recovers only destroys the remaining failed session.
      terminator.destroyExpressSession.mockResolvedValue(undefined);
      const retryResult = await index.destroyMatchingSessions({ sub: 'user-123' });
      expect(retryResult).toEqual({ destroyedSessionCount: 1, subjects: ['user-123'] });
      expect(terminator.destroyExpressSession).toHaveBeenLastCalledWith('sess-2');
    });

    it('expires untouched entries, extends touched entries, and refreshes LRU recency using Temporal fake clocks', async () => {
      vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z') });

      const { index } = createMemoryIndex({ maxSize: 4 });

      await index.registerSession({ sessionId: 'sess-1', storageId: 'sess-1', sub: 'user-1', sid: 'sid-1' });
      await index.registerSession({ sessionId: 'sess-2', storageId: 'sess-2', sub: 'user-2', sid: 'sid-2' });

      // Touching sess-1 refreshes its LRU recency so registering sess-3 evicts sess-2 instead of sess-1.
      vi.advanceTimersByTime(3000 * 1000);
      await index.touchSession({ sessionId: 'sess-1', sub: 'user-1', sid: 'sid-1' });
      await index.registerSession({ sessionId: 'sess-3', storageId: 'sess-3', sub: 'user-3', sid: 'sid-3' });

      await expect(index.destroyMatchingSessions({ sid: 'sid-2' })).resolves.toEqual({ destroyedSessionCount: 0, subjects: [] });

      // Advance past original 3600s TTL; touched sess-1 survives.
      vi.advanceTimersByTime(700 * 1000);
      await expect(index.destroyMatchingSessions({ sid: 'sid-1' })).resolves.toEqual({ destroyedSessionCount: 1, subjects: ['user-1'] });
    });

    it('tracks logout_token jti deduplication with TTL expiry', async () => {
      vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z') });
      const { index } = createMemoryIndex();

      await expect(index.hasProcessedLogoutToken('jti-1')).resolves.toBe(false);
      await index.markLogoutTokenProcessed('jti-1', 360);
      await expect(index.hasProcessedLogoutToken('jti-1')).resolves.toBe(true);

      vi.advanceTimersByTime(361 * 1000);
      await expect(index.hasProcessedLogoutToken('jti-1')).resolves.toBe(false);
    });
  });

  describe('DefaultAuthSessionTerminator', () => {
    it('throws AppError when expressSessionStore is unavailable and delegates when registered', async () => {
      const terminator = new DefaultAuthSessionTerminator();

      await expect(terminator.destroyExpressSession('sess-1')).rejects.toMatchObject({
        errorCode: ErrorCodes.PLT_SESS_EXPRESS_SESSION_UNAVAILABLE,
      });

      const storeDestroy = vi.fn((_sid: string, callback?: (err?: unknown) => void) => {
        callback?.();
      });
      setSingleton('expressSessionStore', { destroy: storeDestroy } as unknown as ExpressSessionStore);

      await expect(terminator.destroyExpressSession('sess-1')).resolves.toBeUndefined();
      expect(storeDestroy).toHaveBeenCalledWith('sess-1', expect.any(Function));
    });
  });

  describe('redis backend', () => {
    it('writes per-field TTL hashes, skips malformed entries, destroys matches, and tracks jti', async () => {
      const hashes = new Map<string, Map<string, string>>();
      const mockRedis = {
        hSetEx: vi.fn((key: string, [field, value]: [string, string]) => {
          let map = hashes.get(key);

          if (!map) {
            map = new Map();
            hashes.set(key, map);
          }

          map.set(field, value);
          return 1;
        }),
        hGet: vi.fn((key: string, field: string) => hashes.get(key)?.get(field) ?? null),
        hGetAll: vi.fn((key: string) => Object.fromEntries(hashes.get(key) ?? [])),
        hDel: vi.fn((key: string, field: string) => {
          hashes.get(key)?.delete(field);
          return 1;
        }),
        hpExpire: vi.fn(() => [1]),
      };

      const getClient = vi.fn().mockResolvedValue(mockRedis as unknown as RedisClient);
      const backend = new RedisAuthSessionIndexBackend({ SESSION_KEY_PREFIX: 'SESSION:' }, getClient);
      const jtiStore = new RedisStore<boolean>('SESSION:AUTH_BCL:JTI', { client: getClient });
      const terminator = mock<AuthSessionTerminator>();
      terminator.destroyExpressSession.mockResolvedValue(undefined);
      terminator.deleteSessionStorage.mockResolvedValue(undefined);

      const index = new DefaultAuthSessionIndex(backend, jtiStore, terminator, defaultConfig);

      await index.registerSession({ sessionId: 'sess-1', storageId: 'orig-1', sub: 'user:1', sid: 'sid:1' });
      expect(mockRedis.hSetEx).toHaveBeenCalledWith('SESSION:AUTH_BCL:SUB:user%3A1', ['sess-1', JSON.stringify({ storageId: 'orig-1', sub: 'user:1', sid: 'sid:1' })], { expiration: { type: 'PX', value: 3_600_000 } });
      expect(mockRedis.hSetEx).toHaveBeenCalledWith('SESSION:AUTH_BCL:SID:sid%3A1', ['sess-1', JSON.stringify({ storageId: 'orig-1', sub: 'user:1', sid: 'sid:1' })], { expiration: { type: 'PX', value: 3_600_000 } });

      await index.touchSession({ sessionId: 'sess-1', sub: 'user:1', sid: 'sid:1' });
      expect(mockRedis.hpExpire).toHaveBeenCalledWith('SESSION:AUTH_BCL:SID:sid%3A1', 'sess-1', 3_600_000);

      // Inject a malformed entry into the hash to ensure it is safely skipped.
      hashes.get('SESSION:AUTH_BCL:SID:sid%3A1')?.set('corrupt-sess', '{bad-json');

      const result = await index.destroyMatchingSessions({ sid: 'sid:1' });
      expect(result).toEqual({ destroyedSessionCount: 1, subjects: ['user:1'] });
      expect(terminator.destroyExpressSession).toHaveBeenCalledExactlyOnceWith('sess-1');
      expect(terminator.deleteSessionStorage).toHaveBeenCalledExactlyOnceWith('orig-1');
      expect(mockRedis.hDel).toHaveBeenCalledWith('SESSION:AUTH_BCL:SID:sid%3A1', 'sess-1');
      expect(mockRedis.hDel).toHaveBeenCalledWith('SESSION:AUTH_BCL:SUB:user%3A1', 'sess-1');

      await expect(index.hasProcessedLogoutToken('jti-redis-1')).resolves.toBe(false);
      await index.markLogoutTokenProcessed('jti-redis-1', 360);
      await expect(index.hasProcessedLogoutToken('jti-redis-1')).resolves.toBe(true);
    });
  });
});
