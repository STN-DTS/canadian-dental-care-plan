import type { CacheProvider, GetOptions, GetOrSetForeverOptions, GetOrSetOptions } from 'bentocache/types';
import { Brand } from 'effect';

import { normalizeCacheIdentifier } from '~/.server/caching/cache';
import type { GlobalCache } from '~/.server/caching/cache';

const brandCacheProvider = Brand.nominal<CacheProvider & GlobalCache>();

function normalizeKeyOptions<T extends { key: string }>(options: T) {
  return { ...options, key: normalizeCacheIdentifier(options.key) };
}

/**
 * Keeps constructors synchronous while connecting a shared cache on its first
 * operation. Names and keys are normalized here, not in services. Namespace
 * segments are encoded so nested namespaces cannot collide. Request-dependent
 * keys must be hashed with cacheKey before entering this case-insensitive layer.
 */
export function lazyCache(resolve: () => Promise<CacheProvider>, disconnect: () => Promise<void>): CacheProvider & GlobalCache {
  const cache: CacheProvider = {
    set: async (options) => await (await resolve()).set(normalizeKeyOptions(options)),
    setForever: async (options) => await (await resolve()).setForever(normalizeKeyOptions(options)),
    async get<T>(options: GetOptions<T>): Promise<T> {
      return await (await resolve()).get<T>(normalizeKeyOptions(options));
    },
    async getOrSet<T>(options: GetOrSetOptions<T>): Promise<T> {
      return await (await resolve()).getOrSet(normalizeKeyOptions(options));
    },
    async getOrSetForever<T>(options: GetOrSetForeverOptions<T>): Promise<T> {
      return await (await resolve()).getOrSetForever(normalizeKeyOptions(options));
    },
    has: async (options) => await (await resolve()).has(normalizeKeyOptions(options)),
    missing: async (options) => await (await resolve()).missing(normalizeKeyOptions(options)),
    pull: async (key) => await (await resolve()).pull(normalizeCacheIdentifier(key)),
    delete: async (options) => await (await resolve()).delete(normalizeKeyOptions(options)),
    deleteMany: async (options) => await (await resolve()).deleteMany({ ...options, keys: options.keys.map(normalizeCacheIdentifier) }),
    deleteByTag: async (options) => await (await resolve()).deleteByTag(options),
    expire: async (options) => await (await resolve()).expire(normalizeKeyOptions(options)),
    clear: async (options) => await (await resolve()).clear(options),
    prune: async () => await (await resolve()).prune(),
    namespace: (name) => {
      const namespace = normalizeCacheIdentifier(name);

      if (!namespace) {
        throw new Error('Cache namespace must not be empty.');
      }

      return lazyCache(async () => (await resolve()).namespace(encodeURIComponent(namespace)), disconnect);
    },
    disconnect,
  };

  return brandCacheProvider(cache);
}
