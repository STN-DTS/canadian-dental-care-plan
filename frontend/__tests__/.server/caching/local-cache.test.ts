import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { createLocalCache } from '~/.server/caching/local-cache';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';

describe('createLocalCache', () => {
  it('logs local cache hits, misses and writes without logging values', async () => {
    const logger = mock<Logger>();
    vi.mocked(createLogger).mockReturnValueOnce(logger);
    const cache = createLocalCache<string>({ maxItems: 1 });
    const factory = vi.fn(() => 'local-token-canary');

    await cache.getOrSet('local-person@example.test', factory);
    await cache.getOrSet('local-person@example.test', factory);

    expect(factory).toHaveBeenCalledOnce();
    expect(logger.trace).toHaveBeenCalledWith('BentoCache local: lookup miss (store=LOCAL_CACHE, key=[redacted])');
    expect(logger.trace).toHaveBeenCalledWith('BentoCache local: lookup hit (store=LOCAL_CACHE, key=[redacted], graced=false)');
    expect(logger.debug).toHaveBeenCalledWith('BentoCache local: entry write completed (store=LOCAL_CACHE, key=[redacted])');
    expect(JSON.stringify([logger.trace.mock.calls, logger.debug.mock.calls])).not.toContain('local-token-canary');
    expect(JSON.stringify([logger.trace.mock.calls, logger.debug.mock.calls])).not.toContain('local-person@example.test');
  });

  it('preserves class instances and evicts the least recently used entry at the exact limit', async () => {
    class Value {
      read(): string {
        return 'value';
      }
    }
    const cache = createLocalCache<Value>({ maxItems: 2 });
    const a = new Value();
    const factory = vi.fn(() => new Value());
    const pending = cache.getOrSet('a', () => a);
    expect(pending).toBeInstanceOf(Promise);
    expect(await pending).toBe(a);
    await cache.getOrSet('b', factory);
    const cached = await cache.getOrSet('a', factory);
    expect(cached).toBe(a);
    expect(cached.read()).toBe('value');
    await cache.getOrSet('c', factory);
    await cache.getOrSet('b', factory);
    expect(factory).toHaveBeenCalledTimes(3);
  });

  it('expires entries and retries factories that throw', async () => {
    vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z') });
    const cache = createLocalCache<number>({ maxItems: 1, ttlMilliseconds: 1000 });
    const factory = vi.fn(() => 1);
    expect(await cache.getOrSet('key', factory)).toBe(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(await cache.getOrSet('key', factory)).toBe(1);
    expect(factory).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(2);
    await cache.getOrSet('key', factory);
    expect(factory).toHaveBeenCalledTimes(2);
    await cache.clear();
    const error = new Error('factory failed');
    await expect(
      cache.getOrSet('key', () => {
        throw error;
      }),
    ).rejects.toBe(error);
    await cache.getOrSet('key', factory);
    expect(factory).toHaveBeenCalledTimes(3);
  });

  it('retains entries indefinitely when no TTL is configured', async () => {
    vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z') });
    const cache = createLocalCache<object>({ maxItems: 1 });
    const factory = vi.fn(() => ({}));
    const first = await cache.getOrSet('key', factory);

    await vi.advanceTimersByTimeAsync(86_400_000);
    expect(await cache.getOrSet('key', factory)).toBe(first);
    expect(factory).toHaveBeenCalledOnce();
  });

  it('bypasses caching when TTL is zero', async () => {
    const cache = createLocalCache<object>({ maxItems: 1, ttlMilliseconds: 0 });
    const factory = vi.fn(() => ({}));
    const first = await cache.getOrSet('key', factory);
    expect(await cache.getOrSet('key', factory)).not.toBe(first);
    expect(factory).toHaveBeenCalledTimes(2);
  });

  it('keeps case-sensitive arbitrary keys distinct and isolates cache instances', async () => {
    const cache = createLocalCache<object>({ maxItems: 2 });
    const first = await cache.getOrSet('2026-07-01T00:00:00Z', () => ({}));
    const other = await cache.getOrSet('2026-07-01t00:00:00z', () => ({}));
    expect(other).not.toBe(first);
    expect(await cache.getOrSet('2026-07-01T00:00:00Z', () => ({}))).toBe(first);

    const isolated = createLocalCache<object>({ maxItems: 1 });
    expect(await isolated.getOrSet('2026-07-01T00:00:00Z', () => ({}))).not.toBe(first);
  });
});
