import { BentoCache, bentostore } from 'bentocache';
import { memoryDriver } from 'bentocache/drivers/memory';

import { createBentoEventLogger } from '~/.server/caching/bento-events';
import { createBentoLogger } from '~/.server/caching/bento-logger';
import { getOrSet } from '~/.server/caching/cache';
import { createLogger } from '~/.server/logging';

export interface LocalCacheOptions {
  /** Maximum number of entries; least recently used entries are evicted first. */
  readonly maxItems: number;
  /** Entry lifetime in milliseconds or as a duration string. Omit to keep entries until evicted; `0` disables caching. */
  readonly ttl?: number | string;
}

/** A bounded in-process cache whose values keep their identity. */
export interface LocalCache<T> {
  /** Returns the cached value for `key`, or computes and stores it. Factory errors are rethrown and not cached. */
  getOrSet(key: string, factory: () => T | Promise<T>): Promise<T>;
  /** Removes every entry. */
  clear(): Promise<void>;
}

/**
 * Isolated, bounded BentoCache memory caching for local computations and class
 * instances. Serialization is disabled so cached values retain their identity.
 */
export function createLocalCache<T>(options: LocalCacheOptions): LocalCache<T> {
  const { maxItems, ttl } = options;

  if (!Number.isSafeInteger(maxItems) || maxItems < 1) {
    throw new RangeError('Local cache maxItems must be a positive safe integer.');
  }

  if (typeof ttl === 'number' && (!Number.isFinite(ttl) || ttl < 0)) {
    throw new RangeError('Local cache TTL must be a finite non-negative number.');
  }

  const logger = createBentoLogger(createLogger('LocalCache'));
  const cache = new BentoCache({
    default: 'LOCAL_CACHE',
    logger,
    plugins: [createBentoEventLogger(logger, 'local')],
    stores: {
      LOCAL_CACHE: bentostore().useL1Layer(memoryDriver({ maxItems, serialize: false })),
    },
  });

  return {
    async getOrSet(key: string, factory: () => T | Promise<T>): Promise<T> {
      if (ttl === 0) {
        return await factory();
      }

      return await getOrSet(cache.use(), {
        key,
        factory,
        ttl,
      });
    },
    async clear(): Promise<void> {
      await cache.clear();
    },
  };
}
