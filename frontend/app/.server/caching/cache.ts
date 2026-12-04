import { errors } from 'bentocache';
import type { Brand } from 'effect';
import { String as Str } from 'effect';
import { createHash } from 'node:crypto';

import { getCorrelationId } from '~/.server/context/correlation-context';
import { runOutsideRequestContext } from '~/.server/middlewares/context-storage';
import { createAppError } from '~/.server/utils/error-utils';
import { isAppError } from '~/errors/app-error';

/**
 * Supported cache key inputs for {@link cacheKey} and {@link getOrSet}:
 * - `string`: single identifier (hashes identically to a 1-element array or set)
 * - `readonly string[]`: ordered positional tuple (exact order and duplicates preserved)
 * - `ReadonlySet<string>`: unordered distinct set (sorted before hashing)
 */
export type CacheKeyInput = string | readonly string[] | ReadonlySet<string>;

/** Options supported by the application's {@link getOrSet} cache helper. */
export interface CacheGetOrSetOptions<T> {
  /** Cache key, ordered tuple, or unordered set; hashed automatically via {@link cacheKey}. */
  readonly key: CacheKeyInput;
  readonly factory: () => T | Promise<T>;
  /** Entry lifetime in milliseconds or as a duration string; omit for no expiry. */
  readonly ttl?: number | string;
  /** Optional grace period in milliseconds or as a duration string. */
  readonly grace?: number | string;
}

/** Options forwarded to the underlying BentoCache provider, which requires a resolved string key and `null` for no expiry. */
type CacheProviderGetOrSetOptions<T> = Omit<CacheGetOrSetOptions<T>, 'key' | 'ttl'> & {
  readonly key: string;
  readonly ttl: number | string | null;
};

/** A named cache supplied by the application; use the shared getOrSet helper for error handling. */
export type GlobalCache = {
  getOrSet<T>(options: CacheProviderGetOrSetOptions<T>): Promise<T>;
} & Brand.Brand<'GlobalCache'>;

/**
 * Normalizes cache labels without reprocessing canonical identifiers.
 * Effect's configCase can split numeric groups differently on a second pass.
 */
export function normalizeCacheIdentifier(value: string): string {
  return /^[A-Z0-9]+(?:_[A-Z0-9]+)*$/.test(value) ? value : Str.configCase(value);
}

function isReadonlySet(value: readonly string[] | ReadonlySet<string>): value is ReadonlySet<string> {
  return value instanceof Set;
}

/**
 * Produces a stable, unambiguous key without storing raw request identifiers in Redis keys.
 *
 * - Pass a `string` for a single identifier.
 * - Pass a `readonly string[]` for an ordered positional tuple (order and duplicates are preserved).
 * - Pass a `ReadonlySet<string>` for an unordered set of distinct identifiers (sorted before hashing).
 */
export function cacheKey(input: CacheKeyInput): string {
  const parts = typeof input === 'string' ? [input] : isReadonlySet(input) ? [...input].toSorted() : input;
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

/**
 * Gets a cached value or computes and stores it with BentoCache.
 *
 * BentoCache wraps foreground factory failures in `E_FACTORY_ERROR`; this
 * helper rethrows the original cause so callers keep their existing error
 * contract. Other BentoCache errors are rethrown unchanged.
 *
 * @param cache - The cache or cache namespace to read and populate.
 * @param options - The key, factory, TTL, and optional grace period.
 * @returns The cached or newly computed value.
 * @throws The original factory error, or a non-factory BentoCache error.
 */
export async function getOrSet<T>(cache: Pick<GlobalCache, 'getOrSet'>, options: CacheGetOrSetOptions<T>): Promise<T> {
  const key = cacheKey(options.key);
  const hasGrace = options.grace !== undefined && options.grace !== 0;
  // Detach grace-enabled factories so stale-while-revalidate background refreshes
  // do not inherit or retain the triggering request's ALS/OTel context.
  const cacheOptions: CacheProviderGetOrSetOptions<T> = {
    ...options,
    key,
    ttl: options.ttl ?? null,
    ...(hasGrace ? { factory: async () => await runOutsideRequestContext(options.factory) } : {}),
  };

  try {
    return await cache.getOrSet(cacheOptions);
  } catch (error) {
    if (error instanceof errors.E_FACTORY_ERROR) {
      const cause: unknown = error.cause;

      if (hasGrace && isAppError(cause) && cause.correlationId === '') {
        const correlationId = getCorrelationId();

        if (correlationId) {
          throw createAppError(cause.message, cause.errorCode, {
            cause: cause.cause,
            correlationId,
            httpStatusCode: cause.httpStatusCode,
            meta: cause.meta,
          });
        }
      }

      throw cause;
    }

    throw error;
  }
}
