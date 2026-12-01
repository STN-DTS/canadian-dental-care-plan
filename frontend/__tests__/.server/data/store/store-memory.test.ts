import { Option } from 'effect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createStore } from '~/.server/data/store/store-factory';
import { MemoryStore } from '~/.server/data/store/store-memory';
import { RedisStore } from '~/.server/data/store/store-redis';
import { deleteSingleton } from '~/.server/utils/instance-registry';

describe('MemoryStore', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z').epochMilliseconds });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('distinguishes missing keys from null and preserves JSON values', async () => {
    const store = new MemoryStore<{ nested: { values: readonly number[] } } | null>({});

    await expect(store.find('missing')).resolves.toEqual(Option.none());
    await store.set({ key: 'json', value: { nested: { values: [1, 2, 3] } } });
    await store.set({ key: 'nullable', value: null });

    await expect(store.find('json')).resolves.toEqual(Option.some({ nested: { values: [1, 2, 3] } }));
    await expect(store.find('nullable')).resolves.toEqual(Option.some(null));
  });

  it('deletes and clears entries', async () => {
    const store = new MemoryStore<{ count: number }>({});

    await store.set({ key: 'one', value: { count: 1 } });
    await store.set({ key: 'two', value: { count: 2 } });
    await store.delete('one');
    await expect(store.find('one')).resolves.toEqual(Option.none());
    await expect(store.find('two')).resolves.toEqual(Option.some({ count: 2 }));

    await store.clear();
    await expect(store.find('two')).resolves.toEqual(Option.none());
  });

  it('honors store and per-entry TTLs', async () => {
    const store = new MemoryStore<string>({ ttlSeconds: 10 });
    await store.set({ key: 'default', value: 'long' });
    await store.set({ key: 'short', value: 'brief', ttlSeconds: 2 });

    await vi.advanceTimersByTimeAsync(2_001);

    await expect(store.find('short')).resolves.toEqual(Option.none());
    await expect(store.find('default')).resolves.toEqual(Option.some('long'));
  });

  it('treats entries as expired exactly at their deadline for reads, extensions, and touches', async () => {
    const store = new MemoryStore<string>({ ttlSeconds: 2 });
    await store.set({ key: 'find', value: 'a' });
    await store.set({ key: 'extend', value: 'b' });
    await store.set({ key: 'touch', value: 'c' });

    await vi.advanceTimersByTimeAsync(2_000);

    await expect(store.find('find')).resolves.toEqual(Option.none());
    await expect(store.find('extend', { extendTtl: true })).resolves.toEqual(Option.none());
    await expect(store.touch({ key: 'touch' })).resolves.toBe(false);
  });

  it('extends only live entries without changing their serialized values', async () => {
    const store = new MemoryStore<string | null>({ ttlSeconds: 4 });
    await store.set({ key: 'value', value: 'hello' });
    await store.set({ key: 'nullable', value: null });
    await store.set({ key: 'short', value: 'brief', ttlSeconds: 2 });

    await vi.advanceTimersByTimeAsync(3_000);
    await expect(store.find('value', { extendTtl: true })).resolves.toEqual(Option.some('hello'));
    await expect(store.find('nullable', { extendTtl: 6 })).resolves.toEqual(Option.some(null));
    await expect(store.find('short', { extendTtl: 2 })).resolves.toEqual(Option.none());
    await expect(store.find('missing', { extendTtl: true })).resolves.toEqual(Option.none());

    await vi.advanceTimersByTimeAsync(3_000);
    await expect(store.find('value')).resolves.toEqual(Option.some('hello'));
    await expect(store.find('nullable')).resolves.toEqual(Option.some(null));

    await vi.advanceTimersByTimeAsync(1_001);
    await expect(store.find('value')).resolves.toEqual(Option.none());
    await expect(store.find('nullable')).resolves.toEqual(Option.some(null));
  });

  it('refreshes live entries with touch and reports existence when persistent', async () => {
    const store = new MemoryStore<string>({ ttlSeconds: 10 });
    await store.set({ key: 'live', value: 'keep', ttlSeconds: 5 });

    await expect(store.touch({ key: 'live', ttlSeconds: 15 })).resolves.toBe(true);
    await expect(store.touch({ key: 'missing', ttlSeconds: 15 })).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(14_000);
    await expect(store.find('live')).resolves.toEqual(Option.some('keep'));

    const persistentStore = new MemoryStore<string>({});
    await persistentStore.set({ key: 'forever', value: 'stays' });
    await expect(persistentStore.touch({ key: 'forever' })).resolves.toBe(true);
    await expect(persistentStore.touch({ key: 'absent' })).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(persistentStore.find('forever')).resolves.toEqual(Option.some('stays'));
  });

  it('rejects invalid TTL values before mutating memory storage', async () => {
    const store = new MemoryStore<string>({});

    await expect(store.set({ key: 'key', value: 'value', ttlSeconds: 0 })).rejects.toThrow(RangeError);
    await expect(store.find('key', { extendTtl: -1 })).rejects.toThrow(RangeError);
    await expect(store.touch({ key: 'key', ttlSeconds: Number.NaN })).rejects.toThrow(RangeError);
    await expect(store.find('key')).resolves.toEqual(Option.none());
  });

  it('removes expired entries before evicting older live entries at capacity', async () => {
    const store = new MemoryStore<number>({ maxSize: 3 });
    await store.set({ key: 'live', value: 1 });
    await store.set({ key: 'expired-a', value: 2, ttlSeconds: 2 });
    await store.set({ key: 'expired-b', value: 3, ttlSeconds: 2 });

    await vi.advanceTimersByTimeAsync(2_000);
    await store.set({ key: 'new-a', value: 4 });
    await store.set({ key: 'new-b', value: 5 });

    await expect(store.find('expired-a')).resolves.toEqual(Option.none());
    await expect(store.find('expired-b')).resolves.toEqual(Option.none());
    await store.set({ key: 'new-c', value: 6 });

    await expect(store.find('live')).resolves.toEqual(Option.none());
    await expect(store.find('new-a')).resolves.toEqual(Option.some(4));
    await expect(store.find('new-b')).resolves.toEqual(Option.some(5));
    await expect(store.find('new-c')).resolves.toEqual(Option.some(6));
  });

  it('uses the exact maxSize and normal LRU ordering when a live entry is refreshed', async () => {
    const store = new MemoryStore<number>({ maxSize: 2, ttlSeconds: 10 });
    await store.set({ key: 'a', value: 1 });
    await store.set({ key: 'b', value: 2 });

    await expect(store.find('a', { extendTtl: true })).resolves.toEqual(Option.some(1));
    await store.set({ key: 'c', value: 3 });

    await expect(store.find('a')).resolves.toEqual(Option.some(1));
    await expect(store.find('b')).resolves.toEqual(Option.none());
    await expect(store.find('c')).resolves.toEqual(Option.some(3));
  });
});

describe('MemoryStore scopes and touchAll', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z').epochMilliseconds });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('isolates scoped child stores, touches live entries in one scope, and clears only that scope', async () => {
    const root = new MemoryStore<string>({ ttlSeconds: 4 });
    const scopeA = root.scope('a');
    const scopeB = root.scope('b');

    await scopeA.set({ key: 'k1', value: 'a1' });
    await scopeA.set({ key: 'k2', value: 'a2', ttlSeconds: 2 });
    await scopeB.set({ key: 'k1', value: 'b1' });

    await vi.advanceTimersByTimeAsync(2_000);
    await expect(scopeA.find('k2')).resolves.toEqual(Option.none());
    await expect(scopeA.touchAll({ ttlSeconds: 10 })).resolves.toBe(1);

    await vi.advanceTimersByTimeAsync(3_000);
    await expect(scopeA.find('k1')).resolves.toEqual(Option.some('a1'));
    await expect(scopeB.find('k1')).resolves.toEqual(Option.none());

    await scopeB.set({ key: 'k1', value: 'b2' });
    await scopeA.clear();
    await expect(scopeA.find('k1')).resolves.toEqual(Option.none());
    await expect(scopeB.find('k1')).resolves.toEqual(Option.some('b2'));
    expect(() => root.scope('')).toThrow(RangeError);
  });

  it('shares the parent LRU maxSize across scoped child stores', async () => {
    const root = new MemoryStore<number>({ maxSize: 2 });
    const scopeA = root.scope('a');
    const scopeB = root.scope('b');

    await scopeA.set({ key: 'one', value: 1 });
    await scopeB.set({ key: 'two', value: 2 });
    await scopeA.set({ key: 'three', value: 3 });

    await expect(scopeA.find('one')).resolves.toEqual(Option.none());
    await expect(scopeB.find('two')).resolves.toEqual(Option.some(2));
    await expect(scopeA.find('three')).resolves.toEqual(Option.some(3));
  });
});

describe('createStore', () => {
  beforeEach(() => {
    deleteSingleton('stores');
  });

  afterEach(() => {
    deleteSingleton('stores');
  });

  it('returns the same store for matching options and rejects conflicting options', () => {
    const store = createStore('test-factory', { backend: 'memory', ttlSeconds: 60 });

    expect(createStore('test-factory', { backend: 'memory', ttlSeconds: 60 })).toBe(store);
    expect(() => createStore('test-factory', { backend: 'memory', ttlSeconds: 30 })).toThrow('already created with different options');
    expect(() => createStore('test-factory', { backend: 'memory', ttlSeconds: 60, maxSize: 50 })).toThrow('already created with different options');
    expect(store).toBeInstanceOf(MemoryStore);
    expect(createStore('test-factory-redis', { backend: 'redis' })).toBeInstanceOf(RedisStore);
  });
});
