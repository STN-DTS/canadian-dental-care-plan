import { BentoCache, bentostore } from 'bentocache';
import { MemoryDriver } from 'bentocache/drivers/memory';
import type { CacheProvider } from 'bentocache/types';

import { createBentoEventLogger } from '~/.server/caching/bento-events';
import { createBentoLogger } from '~/.server/caching/bento-logger';
import { normalizeCacheIdentifier } from '~/.server/caching/cache';
import type { GlobalCache } from '~/.server/caching/cache';
import { getGlobalCachePrefix } from '~/.server/caching/global-cache-config';
import { lazyCache } from '~/.server/caching/lazy-cache';
import { NodeRedisBus, nodeRedisBus } from '~/.server/caching/node-redis-bus';
import { nodeRedisDriver } from '~/.server/caching/node-redis-driver';
import type { RedisClient } from '~/.server/data/redis/redis-client';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { runOutsideRequestContext } from '~/.server/middlewares/context-storage';
import { deleteSingleton, hasSingleton, singleton } from '~/.server/utils/instance-registry';

/**
 * Each static cache name owns an independent memory LRU.
 */
export interface GlobalCacheOptions {
  /**
   * Maximum number of entries kept in this cache's memory L1 layer, shared by
   * the cache and any of its sub-namespaces. Least recently used entries are
   * evicted first; the Redis L2 layer is not affected.
   */
  maxItems: number;
  /** Health checks stay local; shared API caches may use Redis. */
  mode: 'memory' | 'shared';
}

/**
 * Constructs one isolated cache. Redis invalidations expire peer L1 entries,
 * and subscriptions are ready before the provider can perform any operations.
 */
export async function createCacheProvider(name: string, maxItems: number, prefix: string, log: Logger, connection?: RedisClient): Promise<CacheProvider> {
  const store = bentostore({ prefix });
  const local = new MemoryDriver({ maxItems, prefix });
  store.useL1Layer({ options: { maxItems }, factory: () => local });
  const bus = connection ? new NodeRedisBus(connection, log, () => local.namespace(name).clear()) : undefined;
  let cache: CacheProvider | undefined;

  try {
    if (connection && bus) {
      await bus.connect();
      store.useL2Layer(nodeRedisDriver({ connection }));
      store.useBus(nodeRedisBus(bus));
    }

    const logger = createBentoLogger(log);
    const bento = new BentoCache({
      default: name,
      logger,
      plugins: [createBentoEventLogger(logger, connection ? 'two-layer' : 'memory-only')],
      stores: { [name]: store },
    });
    cache = bento.namespace(name);
    await bus?.ready();
    return cache;
  } catch (error) {
    if (cache) {
      await cache.disconnect();
    } else {
      await bus?.disconnect();
    }

    throw error;
  }
}

interface GlobalCacheRegistryEntry {
  options: GlobalCacheOptions;
  cache: CacheProvider & GlobalCache;
}

/** Dependencies resolved when a registry cache performs its first operation. */
export interface GlobalCacheRegistryOptions {
  /** Returns the Redis key prefix shared by all replicas of the deployment. */
  prefix: () => string;
  /** Returns the Redis client for shared caches, or `undefined` for memory only. */
  connection: () => RedisClient | undefined;
}

/**
 * Owns named caches and their connections.
 *
 * Each name gets its own memory L1 layer, so its size limit is isolated from
 * other caches. BentoCache namespaces in one store share a single LRU, so a
 * per-cache limit needs a per-cache store. Caches connect on first use, which
 * keeps service constructors synchronous. Requesting a name with different
 * options throws.
 */
export class GlobalCacheRegistry {
  private readonly caches = new Map<string, GlobalCacheRegistryEntry>();
  private readonly options: GlobalCacheRegistryOptions;

  constructor(options: GlobalCacheRegistryOptions) {
    this.options = options;
  }

  /**
   * Returns the cache for the given name, creating it on the first request.
   *
   * @param name - The cache to return.
   * @param options - Options used when the cache is first created.
   * @returns The cache provider for the requested name.
   * @throws When the name is invalid, `maxItems` is invalid, or the name was already registered with different options.
   */
  get(name: string, options: GlobalCacheOptions): CacheProvider & GlobalCache {
    const cacheName = normalizeCacheIdentifier(name);

    if (name.includes(':') || !/^[A-Z][A-Z0-9_]*$/.test(cacheName)) {
      throw new Error('Cache names must normalize to uppercase identifiers without namespace separators.');
    }

    if (!Number.isSafeInteger(options.maxItems) || options.maxItems < 1) {
      throw new RangeError('Cache maxItems must be a positive safe integer.');
    }

    const existing = this.caches.get(cacheName);

    if (existing) {
      if (existing.options.mode !== options.mode || existing.options.maxItems !== options.maxItems) {
        throw new Error('Cache was already created with different options.');
      }

      return existing.cache;
    }

    let provider: Promise<CacheProvider> | undefined;
    const cacheOptions = { ...options };

    const resolve = async () => {
      if (!provider) {
        const pending = runOutsideRequestContext(async () => {
          const connection = cacheOptions.mode === 'shared' ? this.options.connection() : undefined;
          return await createCacheProvider(cacheName, cacheOptions.maxItems, this.options.prefix(), createLogger('GlobalCache'), connection);
        });
        provider = pending;

        try {
          return await pending;
        } catch (error) {
          if (provider === pending) {
            provider = undefined;
          }

          throw error;
        }
      }

      return await provider;
    };

    const cache = lazyCache(resolve, async () => {
      if (provider) {
        await (await provider).disconnect();
      }
    });

    this.caches.set(cacheName, { options: cacheOptions, cache });
    return cache;
  }

  /** Closes cache-owned Pub/Sub connections without closing the shared Redis client. */
  async close(): Promise<void> {
    const entries = [...this.caches.values()];
    this.caches.clear();
    await Promise.all(entries.map(async ({ cache }) => await cache.disconnect()));
  }
}

/**
 * Returns a process-wide cache for the given name.
 *
 * The registry survives development rebuilds and is closed by the Express
 * server on shutdown. Shared caches add Redis L2 and invalidation only if the
 * application Redis singleton already exists; they never initialize Redis
 * themselves. Memory caches never access Redis. Prefer injecting
 * `CacheFactory` over calling this function directly.
 *
 * @param name - The cache to return.
 * @param options - Options used when the cache is first created.
 * @returns The cache provider for the requested name.
 */
export function globalCache(name: string, options: GlobalCacheOptions): CacheProvider & GlobalCache {
  const registry = singleton(
    'globalCacheRegistry',
    () =>
      new GlobalCacheRegistry({
        prefix: getGlobalCachePrefix,
        connection: () => (hasSingleton('redisClient') ? singleton('redisClient') : undefined),
      }),
  );
  return registry.get(name, options);
}

/** Closes the process-wide caches without closing the shared Redis client. */
export async function closeGlobalCaches(): Promise<void> {
  if (!hasSingleton('globalCacheRegistry')) {
    return;
  }

  const registry = singleton('globalCacheRegistry');
  deleteSingleton('globalCacheRegistry');
  await registry.close();
}
