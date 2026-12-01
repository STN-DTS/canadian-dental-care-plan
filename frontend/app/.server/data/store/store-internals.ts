/**
 * Shared TTL and immutable snapshot helpers for store backends.
 */
import type { ReadonlyDeep } from 'type-fest';

import type { JsonValue, StoreFindOptions } from '~/.server/data/store/store';
import { secondsToMilliseconds } from '~/utils/units-utils';

/**
 * Converts a TTL to whole milliseconds, rounding up with a minimum of one millisecond.
 *
 * @param ttlSeconds - TTL in seconds.
 * @returns The converted TTL in milliseconds.
 * @throws {RangeError} If `ttlSeconds` is not positive and finite.
 */
export function toTtlMs(ttlSeconds: number): number {
  if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) {
    throw new RangeError('ttlSeconds must be a finite number greater than 0.');
  }

  return Math.max(1, Math.ceil(secondsToMilliseconds(ttlSeconds)));
}

/**
 * Resolves an entry TTL override, falling back to the store TTL.
 *
 * @param ttlSeconds - Optional entry TTL in seconds.
 * @param defaultTtlSeconds - Optional store TTL in seconds.
 * @returns The effective TTL in milliseconds, or `undefined` if neither is set.
 * @throws {RangeError} If the effective TTL is not positive and finite.
 */
export function resolveTtlMs(ttlSeconds: number | undefined, defaultTtlSeconds: number | undefined): number | undefined {
  const effectiveTtlSeconds = ttlSeconds ?? defaultTtlSeconds;
  return effectiveTtlSeconds === undefined ? undefined : toTtlMs(effectiveTtlSeconds);
}

/**
 * Resolves a read's TTL extension, using the store default when the option is `true`.
 *
 * @param extendTtl - `false` or `undefined` to skip extension, `true` for the default, or a TTL in seconds.
 * @param defaultTtlSeconds - Optional store TTL in seconds.
 * @returns The extension in milliseconds, or `undefined` when no TTL applies.
 * @throws {RangeError} If the effective TTL is not positive and finite.
 */
export function resolveExtendTtlMs(extendTtl: StoreFindOptions['extendTtl'], defaultTtlSeconds: number | undefined): number | undefined {
  if (extendTtl === undefined || extendTtl === false) {
    return undefined;
  }

  return resolveTtlMs(typeof extendTtl === 'number' ? extendTtl : undefined, defaultTtlSeconds);
}

/**
 * Iteratively freezes nested objects and arrays in a detached snapshot.
 *
 * @param snapshot - JSON-compatible value to freeze in place.
 * @returns The same value with all nested objects and arrays frozen.
 */
function freezeStoreValue<T extends JsonValue>(snapshot: T | ReadonlyDeep<T>): ReadonlyDeep<T> {
  const pending: unknown[] = [snapshot];

  while (pending.length > 0) {
    const value = pending.pop();

    if (typeof value !== 'object' || value === null) {
      continue;
    }

    for (const child of Object.values(value)) {
      pending.push(child);
    }

    Object.freeze(value);
  }

  return snapshot as ReadonlyDeep<T>;
}

/**
 * Parses JSON and freezes every nested object and array in the resulting snapshot.
 *
 * @param serialized - JSON text read from a store backend.
 * @returns A deeply frozen value.
 * @throws {SyntaxError} If the stored text is not valid JSON.
 */
export function deserializeStoreValue<T extends JsonValue>(serialized: string): ReadonlyDeep<T> {
  return freezeStoreValue<T>(JSON.parse(serialized) as T);
}
