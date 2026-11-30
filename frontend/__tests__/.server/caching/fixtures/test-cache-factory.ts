import type { CacheFactory } from '~/.server/caching/cache-factory';
import { GlobalCacheRegistry } from '~/.server/caching/global-cache';
import { createLocalCache } from '~/.server/caching/local-cache';

/** A memory-only cache factory with its own registry. */
export interface TestCacheFactory extends CacheFactory {
  /** Disconnects every cache created by this factory. */
  close(): Promise<void>;
}

function noRedisConnection(): undefined {
  return;
}

/**
 * Creates real BentoCache caches that never use Redis and share nothing with
 * other tests. Pass the same factory to several instances to test sharing.
 */
export function createTestCacheFactory(): TestCacheFactory {
  const registry = new GlobalCacheRegistry({ prefix: () => 'TEST', connection: noRedisConnection });
  return {
    getGlobalCache: (name, options) => registry.get(name, options),
    createLocalCache,
    close: async () => await registry.close(),
  };
}
