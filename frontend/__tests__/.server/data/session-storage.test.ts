import { Option } from 'effect';
import type { ReadonlyDeep } from 'type-fest';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { getRedisClient } from '~/.server/data/redis/redis-client';
import { calculateSessionTtlSeconds } from '~/.server/data/session-storage';
import { SessionStorageImpl } from '~/.server/data/session-storage-impl';
import { getEnv } from '~/.server/utils/env-utils';
import type { ServerEnv } from '~/.server/utils/env-utils';
import { deleteSingleton } from '~/.server/utils/instance-registry';
import { AppError } from '~/errors/app-error';
import { ErrorCodes } from '~/errors/error-codes';

import { FakeRedisClient } from './redis/fake-redis-client';

vi.mock(import('~/.server/data/redis/redis-client'), () => ({ getRedisClient: vi.fn() }));
vi.mock(import('~/.server/utils/env-utils'), () => ({ getEnv: vi.fn() }));

describe('session-storage', () => {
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
    vi.useRealTimers();
    deleteSingleton('sessionStore');
    deleteSingleton('stores');
  });

  it('reads env lazily once on first operation and reuses the base session store singleton', async () => {
    const storage = new SessionStorageImpl<{ value: string }>('lazy-namespace');
    expect(getEnv).not.toHaveBeenCalled();

    await storage.set('session-a', 'flow-1', { value: 'one' });
    await storage.find('session-a', 'flow-1');
    await storage.delete('session-a', 'flow-1');

    expect(getEnv).toHaveBeenCalledTimes(1);
  });

  it('isolates entries by session and namespace', async () => {
    const publicStorage = new SessionStorageImpl<{ value: string }>('public-application');
    const protectedStorage = new SessionStorageImpl<{ value: string }>('protected-application');

    await publicStorage.set('session-a', 'flow-1', { value: 'public-a' });
    await publicStorage.set('session-b', 'flow-1', { value: 'public-b' });
    await protectedStorage.set('session-a', 'flow-1', { value: 'protected-a' });

    await expect(publicStorage.find('session-a', 'flow-1')).resolves.toEqual(Option.some({ value: 'public-a' }));
    await expect(publicStorage.find('session-b', 'flow-1')).resolves.toEqual(Option.some({ value: 'public-b' }));
    await expect(protectedStorage.find('session-a', 'flow-1')).resolves.toEqual(Option.some({ value: 'protected-a' }));
  });

  it('exposes deeply immutable session data', async () => {
    type State = { nested: { ids: string[] } };
    const storage = new SessionStorageImpl<State>('immutable-state');
    await storage.set('session-a', 'flow-1', { nested: { ids: ['one'] } });

    const found = await storage.find('session-a', 'flow-1');
    expectTypeOf(found).toEqualTypeOf<Option.Option<ReadonlyDeep<State>>>();
    const snapshot = Option.getOrThrow(found);
    expect(Object.isFrozen(snapshot.nested.ids)).toBe(true);
    expect(Reflect.set(snapshot.nested.ids, '0', 'changed')).toBe(false);
    await storage.set('session-a', 'flow-2', snapshot);
    await expect(storage.find('session-a', 'flow-2')).resolves.toEqual(found);
  });

  it('does not confuse session IDs, namespaces, or keys containing the separator', async () => {
    const storageA = new SessionStorageImpl<{ value: string }>('ns-a');
    const storageB = new SessionStorageImpl<{ value: string }>('ns');

    await storageA.set('session:1', 'key', { value: 'first' });

    await expect(storageB.find('session', '1:STATE:NS_A:key')).resolves.toEqual(Option.none());
    await expect(storageB.find('session:1', 'a:key')).resolves.toEqual(Option.none());
    expect(() => new SessionStorageImpl('ns:a')).toThrow('without namespace separators');
  });

  it('expires entries after the drift-adjusted session TTL plus offset without extending on find by default', async () => {
    vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z').epochMilliseconds });
    const client = new FakeRedisClient();
    vi.mocked(getRedisClient).mockResolvedValue(client as never);
    vi.mocked(getEnv).mockReturnValue(
      mock<ServerEnv>({
        SESSION_STORAGE_TYPE: 'redis',
        SESSION_KEY_PREFIX: 'SESSION:',
        SESSION_EXPIRES_SECONDS: 1,
        SESSION_STORAGE_TTL_OFFSET_SECONDS: 2,
        SESSION_STORAGE_MEMORY_MAX_SIZE: 1000,
      }),
    );
    const storage = new SessionStorageImpl<{ value: string }>('applicant', { storageType: 'fixed', ttlSeconds: 4 });

    await storage.set('session-a', 'flow-1', { value: 'temporary' });
    vi.advanceTimersByTime(3_999);
    await expect(storage.find('session-a', 'flow-1')).resolves.toEqual(Option.some({ value: 'temporary' }));
    expect(client.hGetEx).not.toHaveBeenCalled();
    expect(client.hpExpire).not.toHaveBeenCalled();

    vi.advanceTimersByTime(2);
    await expect(storage.find('session-a', 'flow-1')).resolves.toEqual(Option.none());
  });

  it('extends only the read entry on find when storageType is sliding', async () => {
    vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z').epochMilliseconds });
    const client = new FakeRedisClient();
    vi.mocked(getRedisClient).mockResolvedValue(client as never);
    vi.mocked(getEnv).mockReturnValue(
      mock<ServerEnv>({
        SESSION_STORAGE_TYPE: 'redis',
        SESSION_KEY_PREFIX: 'SESSION:',
        SESSION_EXPIRES_SECONDS: 2,
        SESSION_STORAGE_TTL_OFFSET_SECONDS: 1,
        SESSION_STORAGE_MEMORY_MAX_SIZE: 1000,
      }),
    );
    const storage = new SessionStorageImpl<{ value: string }>('public-application', { storageType: 'sliding' });

    // ceil(2 * 1.05) + 1 = 4s
    await storage.set('sid-1', 'flow-1', { value: 'active' });
    await storage.set('sid-1', 'flow-2', { value: 'idle' });

    // Reading at t=2s atomically extends only flow-1's field (HGETEX) to t=6s.
    vi.advanceTimersByTime(2_000);
    await expect(storage.find('sid-1', 'flow-1')).resolves.toEqual(Option.some({ value: 'active' }));
    expect(client.hGetEx).toHaveBeenCalledExactlyOnceWith('SESSION:sid-1:STATE:PUBLIC_APPLICATION', 'flow-1', { expiration: { type: 'PX', value: 4_000 } });

    // At t=5s, flow-1 outlives its original 4s TTL while flow-2 has expired.
    vi.advanceTimersByTime(3_000);
    await expect(storage.find('sid-1', 'flow-2')).resolves.toEqual(Option.none());
    await client.set('SESSION:sid-1', 'express-session');
    await storage.deleteSession('sid-1');
    expect([...client.values.keys()]).toEqual(['SESSION:sid-1']);
    expect([...client.hashes.keys()]).toEqual([]);
  });

  it('touches the fixed key directly for fixed-key namespaces', async () => {
    const client = new FakeRedisClient();
    vi.mocked(getRedisClient).mockResolvedValue(client as never);
    vi.mocked(getEnv).mockReturnValue(
      mock<ServerEnv>({
        SESSION_STORAGE_TYPE: 'redis',
        SESSION_KEY_PREFIX: 'SESSION:',
        SESSION_EXPIRES_SECONDS: 60,
        SESSION_STORAGE_TTL_OFFSET_SECONDS: 10,
        SESSION_STORAGE_MEMORY_MAX_SIZE: 1000,
      }),
    );
    const storage = new SessionStorageImpl<{ value: string }>('profile-email-address', { storageType: 'sliding', fixedKey: 'current' });

    await storage.set('sid-1', 'current', { value: 'pending' });
    await expect(storage.find('sid-1', 'current')).resolves.toEqual(Option.some({ value: 'pending' }));

    expect([...(client.hashes.get('SESSION:sid-1:STATE:PROFILE_EMAIL_ADDRESS')?.keys() ?? [])]).toEqual(['current']);
    await expect(storage.set('sid-1', 'other', { value: 'rejected' })).rejects.toThrow('only accepts the key "current"');

    await storage.touchSession('sid-1');
    expect(client.hKeys).not.toHaveBeenCalled();
    expect(client.hpExpire).toHaveBeenCalledExactlyOnceWith('SESSION:sid-1:STATE:PROFILE_EMAIL_ADDRESS', 'current', 73_000);

    await storage.deleteSession('sid-1');
    expect([...client.hashes.keys()]).toEqual([]);
  });

  it('does not extend fixed-TTL namespaces on touchSession', async () => {
    const client = new FakeRedisClient();
    vi.mocked(getRedisClient).mockResolvedValue(client as never);
    vi.mocked(getEnv).mockReturnValue(
      mock<ServerEnv>({
        SESSION_STORAGE_TYPE: 'redis',
        SESSION_KEY_PREFIX: 'SESSION:',
        SESSION_EXPIRES_SECONDS: 60,
        SESSION_STORAGE_TTL_OFFSET_SECONDS: 10,
        SESSION_STORAGE_MEMORY_MAX_SIZE: 1000,
      }),
    );
    const keyed = new SessionStorageImpl<{ value: string }>('client-application', { storageType: 'fixed', ttlSeconds: 5 });
    const fixed = new SessionStorageImpl<{ value: string }>('applicant', { storageType: 'fixed', fixedKey: 'current', ttlSeconds: 5 });
    await keyed.set('sid-1', 'default', { value: 'cached' });
    await fixed.set('sid-1', 'current', { value: 'cached' });

    await keyed.touchSession('sid-1');
    await fixed.touchSession('sid-1');

    expect(client.hpExpire).not.toHaveBeenCalled();
  });

  it('honors a per-namespace ttlSeconds override independently of the session TTL', async () => {
    vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z').epochMilliseconds });
    const defaultStorage = new SessionStorageImpl<{ value: string }>('public-application');
    const shortStorage = new SessionStorageImpl<{ value: string }>('client-application', { storageType: 'fixed', ttlSeconds: 2 });

    await defaultStorage.set('session-a', 'flow-1', { value: 'long' });
    await shortStorage.set('session-a', 'default', { value: 'short' });

    vi.advanceTimersByTime(2_001);

    await expect(shortStorage.find('session-a', 'default')).resolves.toEqual(Option.none());
    await expect(defaultStorage.find('session-a', 'flow-1')).resolves.toEqual(Option.some({ value: 'long' }));
  });

  it('touches live entries using the namespace TTL', async () => {
    vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z').epochMilliseconds });
    vi.mocked(getEnv).mockReturnValue(
      mock<ServerEnv>({
        SESSION_STORAGE_TYPE: 'memory',
        SESSION_KEY_PREFIX: 'SESSION:',
        SESSION_EXPIRES_SECONDS: 4,
        SESSION_STORAGE_TTL_OFFSET_SECONDS: 2,
        SESSION_STORAGE_MEMORY_MAX_SIZE: 1000,
      }),
    );
    const storage = new SessionStorageImpl<{ value: string }>('public-application', { storageType: 'sliding' });

    await storage.set('session-a', 'flow-1', { value: 'keep' });
    await storage.set('session-a', 'flow-2', { value: 'drop' });
    await storage.delete('session-a', 'flow-2');

    // At t=5s, touching resets the live entry to t+6s (11s).
    vi.advanceTimersByTime(5_000);
    await storage.touchSession('session-a');

    vi.advanceTimersByTime(5_000);
    await expect(storage.find('session-a', 'flow-1')).resolves.toEqual(Option.some({ value: 'keep' }));
  });

  it('stores one Redis hash per namespace at SESSION:<sid>:STATE:<namespace> with one field per key', async () => {
    const client = new FakeRedisClient();
    vi.mocked(getRedisClient).mockResolvedValue(client as never);
    vi.mocked(getEnv).mockReturnValue(
      mock<ServerEnv>({
        SESSION_STORAGE_TYPE: 'redis',
        SESSION_KEY_PREFIX: 'SESSION:',
        SESSION_EXPIRES_SECONDS: 60,
        SESSION_STORAGE_TTL_OFFSET_SECONDS: 10,
        SESSION_STORAGE_MEMORY_MAX_SIZE: 1000,
      }),
    );

    const storage = new SessionStorageImpl<{ value: string }>('public-application');
    await storage.set('sid-1', 'flow-1', { value: 'hello' });
    await storage.set('sid-1', 'flow-2', { value: 'world' });

    expect(client.hSetEx).toHaveBeenLastCalledWith('SESSION:sid-1:STATE:PUBLIC_APPLICATION', ['flow-2', '{"value":"world"}'], { expiration: { type: 'PX', value: 73_000 } });
    expect([...client.values.keys()]).toEqual([]);
    expect([...client.hashes.keys()]).toEqual(['SESSION:sid-1:STATE:PUBLIC_APPLICATION']);
    expect([...(client.hashes.get('SESSION:sid-1:STATE:PUBLIC_APPLICATION')?.keys() ?? [])]).toEqual(['flow-1', 'flow-2']);

    await storage.deleteSession('sid-1');
    expect(client.unlink).toHaveBeenCalledExactlyOnceWith('SESSION:sid-1:STATE:PUBLIC_APPLICATION');
    expect([...client.hashes.keys()]).toEqual([]);
  });

  it('normalizes equivalent child namespace names to the same keys', async () => {
    const client = new FakeRedisClient();
    vi.mocked(getRedisClient).mockResolvedValue(client as never);
    vi.mocked(getEnv).mockReturnValue(
      mock<ServerEnv>({
        SESSION_STORAGE_TYPE: 'redis',
        SESSION_KEY_PREFIX: 'SESSION:',
        SESSION_EXPIRES_SECONDS: 60,
        SESSION_STORAGE_TTL_OFFSET_SECONDS: 10,
        SESSION_STORAGE_MEMORY_MAX_SIZE: 1000,
      }),
    );

    const dashedStorage = new SessionStorageImpl<{ value: string }>('document-upload-v2', { storageType: 'sliding' });
    const canonicalStorage = new SessionStorageImpl<{ value: string }>('DOCUMENT_UPLOAD_V2', { storageType: 'sliding' });
    await dashedStorage.set('sid-1', 'flow-1', { value: 'active' });

    expect([...client.hashes.keys()]).toEqual(['SESSION:sid-1:STATE:DOCUMENT_UPLOAD_V2']);
    await expect(canonicalStorage.find('sid-1', 'flow-1')).resolves.toEqual(Option.some({ value: 'active' }));
    expect(client.hGetEx).toHaveBeenCalledExactlyOnceWith('SESSION:sid-1:STATE:DOCUMENT_UPLOAD_V2', 'flow-1', { expiration: { type: 'PX', value: 73_000 } });
  });

  it('keeps namespace options scoped to each instance', async () => {
    vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z').epochMilliseconds });
    const short = new SessionStorageImpl<{ value: string }>('shared', { storageType: 'fixed', ttlSeconds: 2 });
    const long = new SessionStorageImpl<{ value: string }>('shared', { storageType: 'fixed', ttlSeconds: 5 });

    await short.set('session-a', 'flow', { value: 'short' });
    await long.set('session-b', 'flow', { value: 'long' });
    vi.advanceTimersByTime(2_001);

    await expect(short.find('session-a', 'flow')).resolves.toEqual(Option.none());
    await expect(long.find('session-b', 'flow')).resolves.toEqual(Option.some({ value: 'long' }));
  });

  it('expires fields independently and touches only the live fields of the hash', async () => {
    vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z').epochMilliseconds });
    const client = new FakeRedisClient();
    vi.mocked(getRedisClient).mockResolvedValue(client as never);
    vi.mocked(getEnv).mockReturnValue(
      mock<ServerEnv>({
        SESSION_STORAGE_TYPE: 'redis',
        SESSION_KEY_PREFIX: 'SESSION:',
        SESSION_EXPIRES_SECONDS: 60,
        SESSION_STORAGE_TTL_OFFSET_SECONDS: 10,
        SESSION_STORAGE_MEMORY_MAX_SIZE: 1000,
      }),
    );
    const storage = new SessionStorageImpl<{ value: string }>('public-application', { storageType: 'sliding' });
    const hashKey = 'SESSION:sid-1:STATE:PUBLIC_APPLICATION';
    await storage.set('sid-1', 'flow-1', { value: 'old' });
    vi.advanceTimersByTime(50_000);
    await storage.set('sid-1', 'flow-2', { value: 'new' });

    // At t=74s flow-1 has expired (TTL=73s); touching refreshes only flow-2 without rewriting values.
    vi.advanceTimersByTime(24_000);
    await storage.touchSession('sid-1');
    expect(client.hpExpire).toHaveBeenCalledExactlyOnceWith(hashKey, ['flow-2'], 73_000);
    expect(client.hSetEx).toHaveBeenCalledTimes(2);
    await expect(storage.find('sid-1', 'flow-1')).resolves.toEqual(Option.none());

    // Deleting the last field removes the hash.
    await storage.delete('sid-1', 'flow-2');
    expect([...client.hashes.keys()]).toEqual([]);
    await storage.touchSession('sid-1');
    expect(client.hpExpire).toHaveBeenCalledOnce();
  });

  it('deletes a single entry without affecting other entries in the session', async () => {
    const storage = new SessionStorageImpl<{ value: number }>('public-application');
    await storage.set('session-a', 'first', { value: 1 });
    await storage.set('session-a', 'second', { value: 2 });

    await storage.delete('session-a', 'first');

    await expect(storage.find('session-a', 'first')).resolves.toEqual(Option.none());
    await expect(storage.find('session-a', 'second')).resolves.toEqual(Option.some({ value: 2 }));
  });

  it('deletes every entry of the namespace for one session without affecting other namespaces or sessions', async () => {
    const publicStorage = new SessionStorageImpl<{ value: number }>('public-application');
    const protectedStorage = new SessionStorageImpl<{ value: number }>('protected-application');

    await publicStorage.set('session-a', 'flow-1', { value: 1 });
    await publicStorage.set('session-a', 'flow-2', { value: 2 });
    await protectedStorage.set('session-a', 'flow-1', { value: 3 });
    await publicStorage.set('session-b', 'flow-1', { value: 4 });

    await publicStorage.deleteSession('session-a');

    await expect(publicStorage.find('session-a', 'flow-1')).resolves.toEqual(Option.none());
    await expect(publicStorage.find('session-a', 'flow-2')).resolves.toEqual(Option.none());
    await expect(protectedStorage.find('session-a', 'flow-1')).resolves.toEqual(Option.some({ value: 3 }));
    await expect(publicStorage.find('session-b', 'flow-1')).resolves.toEqual(Option.some({ value: 4 }));
  });

  it('wraps backend store failures in AppError with PLT_SESS_STORAGE_OPERATION_FAILED and preserves the cause', async () => {
    const redisError = new Error('Connection refused');
    vi.mocked(getRedisClient).mockRejectedValue(redisError);
    vi.mocked(getEnv).mockReturnValue(
      mock<ServerEnv>({
        SESSION_STORAGE_TYPE: 'redis',
        SESSION_KEY_PREFIX: 'SESSION:',
        SESSION_EXPIRES_SECONDS: 60,
        SESSION_STORAGE_TTL_OFFSET_SECONDS: 10,
        SESSION_STORAGE_MEMORY_MAX_SIZE: 1000,
      }),
    );

    const storage = new SessionStorageImpl<{ value: string }>('public-application', { storageType: 'sliding' });

    const error = await storage.find('sid-1', 'flow-1').catch((err: unknown) => err);
    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({
      errorCode: ErrorCodes.PLT_SESS_STORAGE_OPERATION_FAILED,
      cause: redisError,
    });

    await expect(storage.set('sid-1', 'flow-1', { value: 'hello' })).rejects.toMatchObject({
      errorCode: ErrorCodes.PLT_SESS_STORAGE_OPERATION_FAILED,
      cause: redisError,
    });
    await expect(storage.delete('sid-1', 'flow-1')).rejects.toMatchObject({
      errorCode: ErrorCodes.PLT_SESS_STORAGE_OPERATION_FAILED,
      cause: redisError,
    });
    await expect(storage.touchSession('sid-1')).rejects.toMatchObject({
      errorCode: ErrorCodes.PLT_SESS_STORAGE_OPERATION_FAILED,
      cause: redisError,
    });
    await expect(storage.deleteSession('sid-1')).rejects.toMatchObject({
      errorCode: ErrorCodes.PLT_SESS_STORAGE_OPERATION_FAILED,
      cause: redisError,
    });
  });
});

describe('calculateSessionTtlSeconds', () => {
  it('applies the 5% drift allowance rounded up plus any non-negative offset', () => {
    expect(calculateSessionTtlSeconds(15)).toBe(16);
    expect(calculateSessionTtlSeconds(15, 0)).toBe(16);
    expect(calculateSessionTtlSeconds(1200)).toBe(1260);
    expect(calculateSessionTtlSeconds(1200, 300)).toBe(1560);
    expect(calculateSessionTtlSeconds(60, 0.1)).toBe(64);
  });

  it('rejects invalid lifetimes or negative offsets', () => {
    expect(() => calculateSessionTtlSeconds(0)).toThrow(RangeError);
    expect(() => calculateSessionTtlSeconds(-10)).toThrow(RangeError);
    expect(() => calculateSessionTtlSeconds(60, -1)).toThrow(RangeError);
    expect(() => calculateSessionTtlSeconds(60, Number.NaN)).toThrow(RangeError);
  });
});
