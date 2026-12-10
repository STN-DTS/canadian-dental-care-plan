import type { Store as ExpressSessionStore } from 'express-session';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createAuthSessionIndex } from '~/.server/auth/auth-session-index';
import type { RedisClient } from '~/.server/data/redis/redis-client';
import { deleteSingleton, setSingleton } from '~/.server/utils/instance-registry';

describe('AuthSessionIndex', () => {
  afterEach(() => {
    deleteSingleton('expressSessionStore');
  });

  describe('memory backend', () => {
    it('indexes by sid and sub and destroys Express session plus feature storage on sid match', async () => {
      const destroyExpressSession = vi.fn().mockResolvedValue(undefined);
      const deleteSessionStorage = vi.fn().mockResolvedValue(undefined);
      const index = createAuthSessionIndex({
        backend: 'memory',
        keyPrefix: 'SESSION:',
        ttlSeconds: 1200,
        destroyExpressSession,
        deleteSessionStorage,
      });

      await index.registerSession({
        sessionId: 'sess-rotated-2',
        storageId: 'sess-original-1',
        sub: 'user-123',
        sid: 'sid-abc',
      });

      const result = await index.destroyMatchingSessions({ sid: 'sid-abc' });

      expect(result).toEqual({ destroyedSessionCount: 1, subjects: ['user-123'] });
      expect(destroyExpressSession).toHaveBeenCalledExactlyOnceWith('sess-rotated-2');
      expect(deleteSessionStorage).toHaveBeenCalledExactlyOnceWith('sess-original-1');

      // Subsequent lookup by sub is also empty because cleanup removed both buckets.
      await expect(index.destroyMatchingSessions({ sub: 'user-123' })).resolves.toEqual({ destroyedSessionCount: 0, subjects: [] });
    });

    it('enforces sub match when both sid and sub are provided', async () => {
      const destroyExpressSession = vi.fn().mockResolvedValue(undefined);
      const deleteSessionStorage = vi.fn().mockResolvedValue(undefined);
      const index = createAuthSessionIndex({
        backend: 'memory',
        keyPrefix: 'SESSION:',
        ttlSeconds: 1200,
        destroyExpressSession,
        deleteSessionStorage,
      });

      await index.registerSession({ sessionId: 'sess-1', storageId: 'sess-1', sub: 'user-123', sid: 'sid-abc' });

      await expect(index.destroyMatchingSessions({ sid: 'sid-abc', sub: 'other-user' })).resolves.toEqual({ destroyedSessionCount: 0, subjects: [] });
      expect(destroyExpressSession).not.toHaveBeenCalled();

      await expect(index.destroyMatchingSessions({ sid: 'sid-abc', sub: 'user-123' })).resolves.toEqual({ destroyedSessionCount: 1, subjects: ['user-123'] });
      expect(destroyExpressSession).toHaveBeenCalledExactlyOnceWith('sess-1');
    });

    it('destroys all active sessions for sub when only sub is provided', async () => {
      const destroyExpressSession = vi.fn().mockResolvedValue(undefined);
      const deleteSessionStorage = vi.fn().mockResolvedValue(undefined);
      const index = createAuthSessionIndex({
        backend: 'memory',
        keyPrefix: 'SESSION:',
        ttlSeconds: 1200,
        destroyExpressSession,
        deleteSessionStorage,
      });

      await index.registerSession({ sessionId: 'sess-1', storageId: 'sess-1', sub: 'user-123', sid: 'sid-1' });
      await index.registerSession({ sessionId: 'sess-2', storageId: 'sess-2', sub: 'user-123', sid: 'sid-2' });
      await index.registerSession({ sessionId: 'sess-other', storageId: 'sess-other', sub: 'user-999', sid: 'sid-other' });

      const result = await index.destroyMatchingSessions({ sub: 'user-123' });

      expect(result).toEqual({ destroyedSessionCount: 2, subjects: ['user-123'] });
      expect(destroyExpressSession).toHaveBeenCalledWith('sess-1');
      expect(destroyExpressSession).toHaveBeenCalledWith('sess-2');
      expect(destroyExpressSession).not.toHaveBeenCalledWith('sess-other');

      // Other user remains intact.
      await expect(index.destroyMatchingSessions({ sid: 'sid-other' })).resolves.toEqual({ destroyedSessionCount: 1, subjects: ['user-999'] });
    });

    it('removes session entries on unregisterSession', async () => {
      const destroyExpressSession = vi.fn().mockResolvedValue(undefined);
      const deleteSessionStorage = vi.fn().mockResolvedValue(undefined);
      const index = createAuthSessionIndex({
        backend: 'memory',
        keyPrefix: 'SESSION:',
        ttlSeconds: 1200,
        destroyExpressSession,
        deleteSessionStorage,
      });

      await index.registerSession({ sessionId: 'sess-1', storageId: 'sess-1', sub: 'user-123', sid: 'sid-1' });
      await index.unregisterSession({ sessionId: 'sess-1', sub: 'user-123', sid: 'sid-1' });

      await expect(index.destroyMatchingSessions({ sid: 'sid-1' })).resolves.toEqual({ destroyedSessionCount: 0, subjects: [] });
      await expect(index.destroyMatchingSessions({ sub: 'user-123' })).resolves.toEqual({ destroyedSessionCount: 0, subjects: [] });
    });

    it('keeps failed session indexed and rejects when teardown fails partially', async () => {
      const destroyExpressSession = vi.fn(async (sessionId: string) => {
        await Promise.resolve();

        if (sessionId === 'sess-2') {
          throw new Error('redis timeout');
        }
      });
      const deleteSessionStorage = vi.fn().mockResolvedValue(undefined);
      const index = createAuthSessionIndex({
        backend: 'memory',
        keyPrefix: 'SESSION:',
        ttlSeconds: 1200,
        destroyExpressSession,
        deleteSessionStorage,
      });

      await index.registerSession({ sessionId: 'sess-1', storageId: 'sess-1', sub: 'user-123', sid: 'sid-1' });
      await index.registerSession({ sessionId: 'sess-2', storageId: 'sess-2', sub: 'user-123', sid: 'sid-2' });

      await expect(index.destroyMatchingSessions({ sub: 'user-123' })).rejects.toThrow('redis timeout');

      // Retry after Redis recovers only destroys the remaining failed session.
      destroyExpressSession.mockResolvedValue(undefined);
      const retryResult = await index.destroyMatchingSessions({ sub: 'user-123' });
      expect(retryResult).toEqual({ destroyedSessionCount: 1, subjects: ['user-123'] });
      expect(destroyExpressSession).toHaveBeenLastCalledWith('sess-2');
    });

    it('expires untouched entries and extends touched entries using Temporal fake clocks', async () => {
      vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z') });

      const destroyExpressSession = vi.fn().mockResolvedValue(undefined);
      const deleteSessionStorage = vi.fn().mockResolvedValue(undefined);
      const index = createAuthSessionIndex({
        backend: 'memory',
        keyPrefix: 'SESSION:',
        ttlSeconds: 3600,
        destroyExpressSession,
        deleteSessionStorage,
      });

      await index.registerSession({ sessionId: 'sess-1', storageId: 'sess-1', sub: 'user-1', sid: 'sid-1' });
      await index.registerSession({ sessionId: 'sess-2', storageId: 'sess-2', sub: 'user-2', sid: 'sid-2' });

      vi.advanceTimersByTime(3000 * 1000);
      await index.touchSession({ sessionId: 'sess-2', sub: 'user-2', sid: 'sid-2' });

      // Advance past original 3600s TTL; sess-1 expires while touched sess-2 survives.
      vi.advanceTimersByTime(700 * 1000);

      await expect(index.destroyMatchingSessions({ sid: 'sid-1' })).resolves.toEqual({ destroyedSessionCount: 0, subjects: [] });
      await expect(index.destroyMatchingSessions({ sid: 'sid-2' })).resolves.toEqual({ destroyedSessionCount: 1, subjects: ['user-2'] });
    });

    it('tracks logout_token jti deduplication with TTL expiry', async () => {
      vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z') });

      const index = createAuthSessionIndex({
        backend: 'memory',
        keyPrefix: 'SESSION:',
        ttlSeconds: 1200,
        destroyExpressSession: vi.fn().mockResolvedValue(undefined),
        deleteSessionStorage: vi.fn().mockResolvedValue(undefined),
      });

      await expect(index.hasProcessedLogoutToken('jti-1')).resolves.toBe(false);
      await index.markLogoutTokenProcessed('jti-1', 330);
      await expect(index.hasProcessedLogoutToken('jti-1')).resolves.toBe(true);

      vi.advanceTimersByTime(331 * 1000);
      await expect(index.hasProcessedLogoutToken('jti-1')).resolves.toBe(false);
    });

    it('uses the registered expressSessionStore singleton when no destroy override is supplied', async () => {
      const storeDestroy = vi.fn((_sid: string, callback?: (err?: unknown) => void) => {
        callback?.();
      });
      setSingleton('expressSessionStore', { destroy: storeDestroy } as unknown as ExpressSessionStore);

      const deleteSessionStorage = vi.fn().mockResolvedValue(undefined);
      const index = createAuthSessionIndex({
        backend: 'memory',
        keyPrefix: 'SESSION:',
        ttlSeconds: 1200,
        deleteSessionStorage,
      });

      await index.registerSession({ sessionId: 'sess-1', storageId: 'sess-1', sub: 'user-1', sid: 'sid-1' });
      await expect(index.destroyMatchingSessions({ sid: 'sid-1' })).resolves.toEqual({ destroyedSessionCount: 1, subjects: ['user-1'] });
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

      const destroyExpressSession = vi.fn().mockResolvedValue(undefined);
      const deleteSessionStorage = vi.fn().mockResolvedValue(undefined);

      const index = createAuthSessionIndex({
        backend: 'redis',
        keyPrefix: 'SESSION:',
        ttlSeconds: 1200,
        getRedisClient: vi.fn().mockResolvedValue(mockRedis as unknown as RedisClient),
        destroyExpressSession,
        deleteSessionStorage,
      });

      await index.registerSession({ sessionId: 'sess-1', storageId: 'orig-1', sub: 'user:1', sid: 'sid:1' });
      expect(mockRedis.hSetEx).toHaveBeenCalledWith('SESSION:AUTH_BCL:SUB:user%3A1', ['sess-1', JSON.stringify({ storageId: 'orig-1', sub: 'user:1', sid: 'sid:1' })], { expiration: { type: 'PX', value: 3_600_000 } });
      expect(mockRedis.hSetEx).toHaveBeenCalledWith('SESSION:AUTH_BCL:SID:sid%3A1', ['sess-1', JSON.stringify({ storageId: 'orig-1', sub: 'user:1', sid: 'sid:1' })], { expiration: { type: 'PX', value: 3_600_000 } });

      await index.touchSession({ sessionId: 'sess-1', sub: 'user:1', sid: 'sid:1' });
      expect(mockRedis.hpExpire).toHaveBeenCalledWith('SESSION:AUTH_BCL:SID:sid%3A1', 'sess-1', 3_600_000);

      // Inject a malformed entry into the hash to ensure it is safely skipped.
      hashes.get('SESSION:AUTH_BCL:SID:sid%3A1')?.set('corrupt-sess', '{bad-json');

      const result = await index.destroyMatchingSessions({ sid: 'sid:1' });
      expect(result).toEqual({ destroyedSessionCount: 1, subjects: ['user:1'] });
      expect(destroyExpressSession).toHaveBeenCalledExactlyOnceWith('sess-1');
      expect(deleteSessionStorage).toHaveBeenCalledExactlyOnceWith('orig-1');
      expect(mockRedis.hDel).toHaveBeenCalledWith('SESSION:AUTH_BCL:SID:sid%3A1', 'sess-1');
      expect(mockRedis.hDel).toHaveBeenCalledWith('SESSION:AUTH_BCL:SUB:user%3A1', 'sess-1');

      await expect(index.hasProcessedLogoutToken('jti-redis-1')).resolves.toBe(false);
      await index.markLogoutTokenProcessed('jti-redis-1', 330);
      await expect(index.hasProcessedLogoutToken('jti-redis-1')).resolves.toBe(true);
    });
  });
});
