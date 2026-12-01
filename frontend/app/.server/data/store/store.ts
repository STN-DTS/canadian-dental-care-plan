/**
 * Backend-agnostic key-value store contract, implemented by `store-memory.ts` and `store-redis.ts`.
 */
import type { Option } from 'effect';
import type { ReadonlyDeep } from 'type-fest';

import type { RedisClient } from '~/.server/data/redis/redis-client';

/**
 * Values that survive a JSON round-trip, so the in-memory and Redis backends return identical results.
 */
export type JsonValue = string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue | undefined };

export type StoreEntry<T extends JsonValue> = {
  readonly key: string;
  readonly value: T | ReadonlyDeep<T>;
  /** Optional per-entry TTL override in seconds; defaults to the store's configured TTL. */
  readonly ttlSeconds?: number;
};

export type StoreFindOptions = {
  /**
   * Extends a live entry's TTL on read without rewriting its value.
   * Pass `true` to use the store's configured TTL, or a positive number of seconds to override it.
   */
  readonly extendTtl?: boolean | number;
};

export type StoreTouchEntry = {
  readonly key: string;
  /** Optional per-entry TTL override in seconds; defaults to the store's configured TTL. */
  readonly ttlSeconds?: number;
};

export type StoreTouchAllOptions = {
  /** Optional TTL override in seconds; defaults to the store's configured TTL. */
  readonly ttlSeconds?: number;
};

/**
 * An async key-value store. Entries are scoped to the store's namespace (a Redis hash on the Redis backend).
 *
 * Values returned by reads are deeply immutable JSON snapshots.
 * Failed backend operations reject; they are never reported as missing keys.
 */
export type Store<T extends JsonValue> = {
  /** Deletes every entry in this store. On Redis this unlinks the namespace hash in one command. */
  clear(): Promise<void>;

  /** Deletes one entry; missing keys are ignored. */
  delete(key: string): Promise<void>;

  /**
   * Returns `Option.none()` for missing keys and preserves stored `null` values as `Option.some(null)`.
   * Pass `{ extendTtl: true }` or `{ extendTtl: seconds }` to refresh a live entry's TTL on read without rewriting its value.
   */
  find(key: string, options?: StoreFindOptions): Promise<Option.Option<ReadonlyDeep<T>>>;

  /**
   * Returns a lightweight child store scoped to `<namespace>:<name>`.
   * On Redis, the child is a separate hash key sharing the same client and defaults;
   * in memory, it shares the parent's bounded LRU capacity without registering a new singleton.
   */
  scope(name: string): Store<T>;

  /** Overwrites an existing key and refreshes its TTL. */
  set(entry: StoreEntry<T>): Promise<void>;

  /**
   * Refreshes the TTL of an existing key without rewriting its value.
   * Returns whether the key was touched (or existed when no TTL is applied).
   */
  touch(entry: StoreTouchEntry): Promise<boolean>;

  /**
   * Refreshes the TTL of every live entry in this store without rewriting values.
   *
   * @returns The number of entries refreshed, or the number of live entries when no TTL applies.
   */
  touchAll(options?: StoreTouchAllOptions): Promise<number>;
};

export type MemoryStoreOptions = {
  /** Entries never expire when omitted. */
  readonly ttlSeconds?: number;

  /** Maximum number of entries kept by the memory LRU backend. Defaults to 1000. */
  readonly maxSize?: number;
};

export type RedisStoreOptions = {
  /** Entries never expire when omitted. */
  readonly ttlSeconds?: number;

  /** Optional client factory; defaults to a lazy deduplicated `getRedisClient()` resolver. */
  readonly client?: () => Promise<RedisClient>;
};

export type StoreBackend = 'memory' | 'redis';

export type StoreOptions = ({ readonly backend: 'memory' } & MemoryStoreOptions) | ({ readonly backend: 'redis' } & RedisStoreOptions);
