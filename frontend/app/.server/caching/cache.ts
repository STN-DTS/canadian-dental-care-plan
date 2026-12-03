import { errors } from 'bentocache';
import type { Brand } from 'effect';
import { String as Str } from 'effect';
import { createHash } from 'node:crypto';

import { getCorrelationId } from '~/.server/context/correlation-context';
import { runOutsideRequestContext } from '~/.server/middlewares/context-storage';
import { createAppError } from '~/.server/utils/error-utils';
import { isAppError } from '~/errors/app-error';

/** Options supported by the application's cache lookup. */
export interface CacheGetOrSetOptions<T> {
  key: string;
  factory: () => T | Promise<T>;
  /** Entry lifetime in milliseconds or as a duration string; null means no expiry. */
  ttl?: number | string | null;
  /** Optional grace period in milliseconds or as a duration string. */
  grace?: number | string | null | false;
}

/** A named cache supplied by the application; use the shared getOrSet helper for error handling. */
export type GlobalCache = {
  getOrSet<T>(options: CacheGetOrSetOptions<T>): Promise<T>;
} & Brand.Brand<'GlobalCache'>;

/**
 * Normalizes cache labels without reprocessing canonical identifiers.
 * Effect's configCase can split numeric groups differently on a second pass.
 */
export function normalizeCacheIdentifier(value: string): string {
  return /^[A-Z0-9]+(?:_[A-Z0-9]+)*$/.test(value) ? value : Str.configCase(value);
}

/** Produces a stable, unambiguous key without storing raw request identifiers in Redis keys. */
export function cacheKey(parts: readonly string[]): string {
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
  const hasGrace = options.grace !== undefined && options.grace !== null && options.grace !== false && options.grace !== 0;
  // Detach grace-enabled factories so stale-while-revalidate background refreshes
  // do not inherit or retain the triggering request's ALS/OTel context.
  const cacheOptions = hasGrace ? { ...options, factory: async () => await runOutsideRequestContext(options.factory) } : options;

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
