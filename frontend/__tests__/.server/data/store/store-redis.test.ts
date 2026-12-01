import { Option } from 'effect';
import { EventEmitter } from 'node:events';
import type { ReadonlyDeep } from 'type-fest';
import { beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';

import { getRedisClient } from '~/.server/data/redis/redis-client';
import type { RedisClient } from '~/.server/data/redis/redis-client';
import type { JsonValue, Store } from '~/.server/data/store/store';
import { MemoryStore } from '~/.server/data/store/store-memory';
import { RedisStore } from '~/.server/data/store/store-redis';

import { FakeRedisClient } from '../redis/fake-redis-client';

vi.mock(import('~/.server/data/redis/redis-client'), () => ({ getRedisClient: vi.fn() }));

class FailingRedisClient extends EventEmitter {
  readonly isOpen = true;
  readonly isReady = true;
  readonly connect = vi.fn();
  readonly hGet = vi.fn().mockRejectedValue(new Error('Redis unavailable'));
  readonly hGetEx = vi.fn().mockRejectedValue(new Error('Redis unavailable'));
  readonly hExists = vi.fn().mockRejectedValue(new Error('Redis unavailable'));
  readonly hpExpire = vi.fn().mockRejectedValue(new Error('Redis unavailable'));
  readonly hKeys = vi.fn().mockRejectedValue(new Error('Redis unavailable'));
  readonly hSet = vi.fn().mockRejectedValue(new Error('Redis unavailable'));
  readonly hSetEx = vi.fn().mockRejectedValue(new Error('Redis unavailable'));
  readonly hDel = vi.fn().mockRejectedValue(new Error('Redis unavailable'));
  readonly unlink = vi.fn().mockRejectedValue(new Error('Redis unavailable'));
}

describe('RedisStore', () => {
  beforeEach(() => {
    vi.mocked(getRedisClient).mockReset();
  });

  it('uses the shared Redis client and stores JSON values as hash fields under the namespace', async () => {
    const client = new FakeRedisClient();
    vi.mocked(getRedisClient).mockResolvedValue(client as never);
    const store = new RedisStore<string | null>('SESSION', { ttlSeconds: 60 });

    expect(getRedisClient).not.toHaveBeenCalled();
    await store.set({ key: 'a', value: 'hello' });
    await store.set({ key: 'nullable', value: null });

    expect([...(client.hashes.get('SESSION')?.keys() ?? [])]).toEqual(['a', 'nullable']);
    await expect(store.find('a')).resolves.toEqual(Option.some('hello'));
    await expect(store.find('nullable')).resolves.toEqual(Option.some(null));
    await expect(store.find('missing')).resolves.toEqual(Option.none());

    await store.delete('a');
    expect(client.hDel).toHaveBeenCalledWith('SESSION', 'a');
    await expect(store.find('a')).resolves.toEqual(Option.none());
    await store.delete('nullable');
    expect(client.hDel).toHaveBeenLastCalledWith('SESSION', 'nullable');
    expect([...client.hashes.keys()]).toEqual([]);
    expect(client.isOpen).toBe(true);
  });

  it.each([
    { ttlSeconds: 1.001, ttlMs: 1001 },
    { ttlSeconds: 0.0015, ttlMs: 2 },
    { ttlSeconds: 0.0001, ttlMs: 1 },
  ])('rounds $ttlSeconds seconds up to $ttlMs whole milliseconds for Redis TTL commands', async ({ ttlSeconds, ttlMs }) => {
    const client = new FakeRedisClient();
    vi.mocked(getRedisClient).mockResolvedValue(client as never);
    const store = new RedisStore<string>('SESSION', { ttlSeconds });

    await store.set({ key: 'default', value: 'value' });
    expect(client.hSetEx).toHaveBeenLastCalledWith('SESSION', ['default', '"value"'], { expiration: { type: 'PX', value: ttlMs } });

    await store.set({ key: 'override', value: 'value', ttlSeconds });
    expect(client.hSetEx).toHaveBeenLastCalledWith('SESSION', ['override', '"value"'], { expiration: { type: 'PX', value: ttlMs } });

    await store.find('override', { extendTtl: ttlSeconds });
    expect(client.hGetEx).toHaveBeenLastCalledWith('SESSION', 'override', { expiration: { type: 'PX', value: ttlMs } });

    await store.touch({ key: 'override', ttlSeconds });
    expect(client.hpExpire).toHaveBeenLastCalledWith('SESSION', 'override', ttlMs);
  });

  it('uses one atomic HGETEX for sliding reads and plain HGET for fixed reads without rewriting bytes', async () => {
    vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z').epochMilliseconds });

    try {
      const client = new FakeRedisClient();
      vi.mocked(getRedisClient).mockResolvedValue(client as never);
      const store = new RedisStore<string>('SESSION', { ttlSeconds: 4 });
      await store.set({ key: 'sliding', value: 'keep' });
      const originalBytes = client.hashes.get('SESSION')?.get('sliding')?.value;

      client.hGet.mockClear();
      client.hGetEx.mockClear();
      client.hSetEx.mockClear();
      vi.advanceTimersByTime(3_000);

      await expect(store.find('sliding', { extendTtl: true })).resolves.toEqual(Option.some('keep'));
      expect(client.hGetEx).toHaveBeenCalledExactlyOnceWith('SESSION', 'sliding', { expiration: { type: 'PX', value: 4_000 } });
      expect(client.hGet).not.toHaveBeenCalled();
      expect(client.hSetEx).not.toHaveBeenCalled();

      vi.advanceTimersByTime(3_000);
      await expect(store.find('sliding')).resolves.toEqual(Option.some('keep'));
      expect(client.hGet).toHaveBeenCalledExactlyOnceWith('SESSION', 'sliding');
      expect(client.hashes.get('SESSION')?.get('sliding')?.value).toBe(originalBytes);
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses HEXISTS and HPEXPIRE for touch and touchAll', async () => {
    const client = new FakeRedisClient();
    vi.mocked(getRedisClient).mockResolvedValue(client as never);
    const store = new RedisStore<string>('SESSION', { ttlSeconds: 10 });
    await store.set({ key: 'a', value: 'one', ttlSeconds: 2 });
    await store.set({ key: 'b', value: 'two' });

    await expect(store.touch({ key: 'a', ttlSeconds: 5 })).resolves.toBe(true);
    expect(client.hpExpire).toHaveBeenCalledExactlyOnceWith('SESSION', 'a', 5_000);
    await expect(store.touch({ key: 'missing', ttlSeconds: 5 })).resolves.toBe(false);

    await expect(store.touchAll({ ttlSeconds: 15 })).resolves.toBe(2);
    expect(client.hpExpire).toHaveBeenLastCalledWith('SESSION', ['a', 'b'], 15_000);

    const persistent = new RedisStore<string>('PERSISTENT', {});
    await persistent.set({ key: 'forever', value: 'stays' });
    expect(client.hSet).toHaveBeenLastCalledWith('PERSISTENT', 'forever', '"stays"');
    await expect(persistent.touch({ key: 'forever' })).resolves.toBe(true);
    await expect(persistent.touch({ key: 'absent' })).resolves.toBe(false);
    await expect(persistent.touchAll()).resolves.toBe(1);
  });

  it('clears its namespace hash with one UNLINK and scopes child stores to separate hashes sharing client initialization', async () => {
    const client = new FakeRedisClient();
    vi.mocked(getRedisClient).mockResolvedValue(client as never);
    const root = new RedisStore<string>('SESSION', { ttlSeconds: 60 });
    const childA = root.scope('sid:STATE:PUBLIC_APPLICATION');
    const childB = root.scope('sid:STATE:STATUS');

    await Promise.all([childA.set({ key: 'flow-1', value: 'active' }), childB.set({ key: 'flow-2', value: 'pending' })]);
    expect(getRedisClient).toHaveBeenCalledTimes(1);
    expect([...client.hashes.keys()]).toEqual(['SESSION:sid:STATE:PUBLIC_APPLICATION', 'SESSION:sid:STATE:STATUS']);

    await childA.clear();
    expect(client.unlink).toHaveBeenCalledExactlyOnceWith('SESSION:sid:STATE:PUBLIC_APPLICATION');
    expect([...client.hashes.keys()]).toEqual(['SESSION:sid:STATE:STATUS']);
    expect(() => root.scope('')).toThrow(RangeError);
  });

  it('rejects an empty namespace', () => {
    expect(() => new RedisStore('', {})).toThrow(RangeError);
  });

  it('rejects Redis operation failures and retries failed client initialization', async () => {
    const failingClient = new FailingRedisClient();
    vi.mocked(getRedisClient).mockResolvedValue(failingClient as never);
    const failedStore = new RedisStore('SESSION', { ttlSeconds: 60 });

    await expect(failedStore.find('key')).rejects.toThrow('Redis unavailable');
    await expect(failedStore.find('key', { extendTtl: true })).rejects.toThrow('Redis unavailable');
    expect(failingClient.hGetEx).toHaveBeenCalledOnce();
    await expect(failedStore.set({ key: 'key', value: 'value' })).rejects.toThrow('Redis unavailable');
    await expect(failedStore.touch({ key: 'key' })).rejects.toThrow('Redis unavailable');
    expect(failingClient.hpExpire).toHaveBeenCalledOnce();
    await expect(failedStore.touchAll()).rejects.toThrow('Redis unavailable');
    await expect(failedStore.delete('key')).rejects.toThrow('Redis unavailable');
    await expect(failedStore.clear()).rejects.toThrow('Redis unavailable');

    const client = new FakeRedisClient();
    vi.mocked(getRedisClient)
      .mockReset()
      .mockRejectedValueOnce(new Error('Connection refused'))
      .mockResolvedValueOnce(client as never);
    const retryStore = new RedisStore<string>('SESSION', {});

    await expect(retryStore.find('missing')).rejects.toThrow('Connection refused');
    await expect(retryStore.find('missing')).resolves.toEqual(Option.none());
    expect(getRedisClient).toHaveBeenCalledTimes(2);
  });

  it('shares initialization and keeps a concurrent retry after a shared failure', async () => {
    let rejectAttempt!: (error: Error) => void;
    let resolveRetry!: (client: RedisClient) => void;
    const failedAttempt = new Promise<RedisClient>((_resolve, reject) => {
      rejectAttempt = reject;
    });
    const retryAttempt = new Promise<RedisClient>((resolve) => {
      resolveRetry = resolve;
    });
    const connectionError = new Error('Connection refused');
    const client = new FakeRedisClient();
    vi.mocked(getRedisClient).mockReturnValueOnce(failedAttempt).mockReturnValue(retryAttempt);
    const store = new RedisStore('SESSION', {});

    const first = store.find('first');
    const retry = (async () => {
      try {
        await failedAttempt;
      } catch (error) {
        if (error !== connectionError) {
          throw error;
        }

        return await store.find('retry');
      }

      throw new Error('Initialization unexpectedly succeeded.');
    })();
    const second = store.find('second');
    const failures = Promise.allSettled([first, second]);
    expect(getRedisClient).toHaveBeenCalledTimes(1);

    rejectAttempt(connectionError);
    await Promise.resolve();

    const overlappingRetry = store.find('overlapping');
    expect(getRedisClient).toHaveBeenCalledTimes(2);
    resolveRetry(client as never);

    await expect(retry).resolves.toEqual(Option.none());
    await expect(overlappingRetry).resolves.toEqual(Option.none());
    expect(await failures).toEqual([
      { status: 'rejected', reason: connectionError },
      { status: 'rejected', reason: connectionError },
    ]);
  });
});

describe.each(['memory', 'redis'] as const)('%s store immutable values', (backend) => {
  it('returns deeply frozen snapshots from reads without freezing caller-owned inputs', async () => {
    type Payload = { nested: { items: [{ label: string; tags: string[] }] }; optional?: string | undefined };

    vi.mocked(getRedisClient)
      .mockReset()
      .mockResolvedValue(new FakeRedisClient() as never);
    const store: Store<Payload> = backend === 'memory' ? new MemoryStore<Payload>({}) : new RedisStore<Payload>('SESSION', {});
    const input: Payload = { nested: { items: [{ label: 'original', tags: ['initial'] }] }, optional: undefined };
    await store.set({ key: 'state', value: input });

    const found = await store.find('state');
    expectTypeOf(found).toEqualTypeOf<Option.Option<ReadonlyDeep<Payload>>>();
    const snapshot = Option.getOrThrow(found);
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.nested)).toBe(true);
    expect(Object.isFrozen(snapshot.nested.items)).toBe(true);
    expect(Object.isFrozen(snapshot.nested.items[0])).toBe(true);
    expect(Object.isFrozen(snapshot.nested.items[0].tags)).toBe(true);
    expect(Object.hasOwn(snapshot, 'optional')).toBe(false);
    expect(Reflect.set(snapshot.nested.items[0], 'label', 'changed')).toBe(false);
    expect(Reflect.set(snapshot.nested.items[0].tags, '0', 'changed')).toBe(false);
    expect(Object.isFrozen(input.nested.items[0].tags)).toBe(false);
    input.nested.items[0].tags[0] = 'caller change';
    expect(snapshot.nested.items[0].tags).toEqual(['initial']);
  });

  it('preserves primitive and null values, deletion, and serialization errors', async () => {
    vi.mocked(getRedisClient)
      .mockReset()
      .mockResolvedValue(new FakeRedisClient() as never);
    const store: Store<JsonValue> = backend === 'memory' ? new MemoryStore<JsonValue>({}) : new RedisStore<JsonValue>('SESSION', {});

    await store.set({ key: 'state', value: 'text' });
    await expect(store.find('state')).resolves.toEqual(Option.some('text'));
    await store.set({ key: 'state', value: 0 });
    await expect(store.find('state')).resolves.toEqual(Option.some(0));
    await store.set({ key: 'state', value: false });
    await expect(store.find('state')).resolves.toEqual(Option.some(false));
    await store.set({ key: 'state', value: null });
    await expect(store.find('state')).resolves.toEqual(Option.some(null));

    const cyclic: { [key: string]: JsonValue | undefined } = {};
    cyclic.self = cyclic;
    await expect(store.set({ key: 'state', value: cyclic })).rejects.toThrow(TypeError);
    await expect(store.find('state')).resolves.toEqual(Option.some(null));
    await store.delete('state');
    await expect(store.find('state')).resolves.toEqual(Option.none());
  });
});
