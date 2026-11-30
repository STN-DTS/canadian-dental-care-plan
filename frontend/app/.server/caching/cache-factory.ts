import { injectable } from 'inversify';

import type { GlobalCache } from '~/.server/caching/cache';
import { globalCache } from '~/.server/caching/global-cache';
import type { GlobalCacheOptions } from '~/.server/caching/global-cache';
import { createLocalCache } from '~/.server/caching/local-cache';
import type { LocalCache, LocalCacheOptions } from '~/.server/caching/local-cache';

/**
 * Supplies caches to injectable classes.
 *
 * Inject `TYPES.CacheFactory` instead of importing cache modules so tests can
 * pass an isolated, memory-only factory rather than mocking modules or
 * resetting process-wide caches.
 */
export interface CacheFactory {
  /**
   * Returns the named cache shared by every caller in the process. Shared
   * caches also use Redis L2 when the application Redis client exists.
   *
   * @param name - Static cache name, normalized to an uppercase identifier.
   * @param options - Memory size limit and whether the cache may use Redis.
   * @returns The same cache for every call with the same name.
   */
  getGlobalCache(name: string, options: GlobalCacheOptions): GlobalCache;

  /**
   * Creates a memory cache owned by the caller. Values are not serialized, so
   * class instances and functions keep their identity.
   *
   * @param options - Memory size limit and optional TTL.
   * @returns A new cache.
   */
  createLocalCache<T>(options: LocalCacheOptions): LocalCache<T>;
}

/** Uses the process-wide cache registry closed by the server on shutdown. */
@injectable()
export class DefaultCacheFactory implements CacheFactory {
  getGlobalCache(name: string, options: GlobalCacheOptions): GlobalCache {
    return globalCache(name, options);
  }

  createLocalCache<T>(options: LocalCacheOptions): LocalCache<T> {
    return createLocalCache<T>(options);
  }
}
