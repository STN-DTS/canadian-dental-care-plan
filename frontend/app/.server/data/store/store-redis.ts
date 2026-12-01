import { Option } from 'effect';
import type { ReadonlyDeep } from 'type-fest';

import { getRedisClient } from '~/.server/data/redis/redis-client';
import type { RedisClient } from '~/.server/data/redis/redis-client';
import type { JsonValue, RedisStoreOptions, Store, StoreEntry, StoreFindOptions, StoreTouchAllOptions, StoreTouchEntry } from '~/.server/data/store/store';
import { deserializeStoreValue, resolveExtendTtlMs, resolveTtlMs } from '~/.server/data/store/store-internals';

function toInteger(reply: unknown): number {
  if (reply instanceof Error) {
    throw reply;
  }

  if (typeof reply !== 'number') {
    throw new TypeError('Redis returned an unexpected result for a store operation.');
  }

  return reply;
}

function isSingleFieldRefreshed(reply: unknown): boolean {
  if (reply instanceof Error) {
    throw reply;
  }

  if (reply === null) {
    return false;
  }

  if (!Array.isArray(reply)) {
    throw new TypeError('Redis returned an unexpected result for a store operation.');
  }

  return reply.length > 0 && toInteger(reply[0]) === 1;
}

function createClientResolver(): () => Promise<RedisClient> {
  let clientPromise: Promise<RedisClient> | undefined;

  return async () => {
    const pending = (clientPromise ??= getRedisClient());

    try {
      return await pending;
    } catch (error) {
      if (clientPromise === pending) {
        clientPromise = undefined;
      }

      throw error;
    }
  };
}

/**
 * Redis {@link Store} over the shared application Redis client.
 *
 * Entries are fields of one Redis hash keyed by the store's namespace, with per-field TTLs (Redis 8.0+).
 * Sliding reads use one atomic `HGETEX ... PX`, writes use `HSETEX ... PX` (or `HSET` without a TTL),
 * touches use `HPEXPIRE`, and `clear()` unlinks the hash in one command. The shared client owns its
 * connection lifecycle and is never closed by the store. Initialization and command failures reject
 * operations; the store does not fall back to memory.
 */
export class RedisStore<T extends JsonValue> implements Store<T> {
  private readonly namespace: string;
  private readonly options: RedisStoreOptions;
  private readonly client: () => Promise<RedisClient>;

  /**
   * Creates a Redis store that connects lazily when needed.
   *
   * @param namespace - Non-empty Redis hash key for the store's entries.
   * @param options - Store defaults, including an optional TTL in seconds and optional `client` factory.
   * @throws {RangeError} If the namespace is empty.
   */
  constructor(namespace: string, options: RedisStoreOptions) {
    if (namespace === '') {
      throw new RangeError('Redis store namespace must not be empty.');
    }

    this.namespace = namespace;
    this.options = options;
    this.client = options.client ?? createClientResolver();
  }

  /**
   * Returns a lightweight child store backed by the hash `<namespace>:<name>`, sharing the parent's client resolver.
   *
   * @param name - Non-empty child scope segment.
   * @throws {RangeError} If the scope name is empty.
   */
  scope(name: string): Store<T> {
    if (name === '') {
      throw new RangeError('Store scope must not be empty.');
    }

    return new RedisStore<T>(`${this.namespace}:${name}`, { ...this.options, client: this.client });
  }

  /**
   * Reads a hash field with `HGET`, or atomically reads and refreshes its field TTL with `HGETEX ... PX`
   * (Redis 8.0+) when a TTL extension is resolved. Neither command rewrites the stored JSON.
   *
   * @param key - The entry key (hash field).
   * @param options - Optional TTL extension, using the store default when `extendTtl` is `true`.
   * @returns `Option.none()` if missing or expired, otherwise a deeply immutable value, including `null`.
   * @throws {RangeError} If the effective extension TTL is not positive and finite.
   */
  async find(key: string, options?: StoreFindOptions): Promise<Option.Option<ReadonlyDeep<T>>> {
    const extendTtlMs = resolveExtendTtlMs(options?.extendTtl, this.options.ttlSeconds);
    const client = await this.client();
    const value = extendTtlMs === undefined ? await client.hGet(this.namespace, key) : (await client.hGetEx(this.namespace, key, { expiration: { type: 'PX', value: extendTtlMs } }))[0];

    if (value === null || value === undefined) {
      return Option.none();
    }

    return Option.some(deserializeStoreValue<T>(value));
  }

  /**
   * Writes a JSON value as a hash field with `HSETEX ... PX` (Redis 8.0+), or `HSET` when no TTL applies
   * (which also removes any previous field TTL).
   *
   * @param entry - Key, JSON value, and optional TTL override in seconds.
   * @throws {RangeError} If the effective TTL is not positive and finite.
   */
  async set({ key, value, ttlSeconds }: StoreEntry<T>): Promise<void> {
    const ttlMs = resolveTtlMs(ttlSeconds, this.options.ttlSeconds);
    const serialized = JSON.stringify(value);
    const client = await this.client();

    if (ttlMs === undefined) {
      await client.hSet(this.namespace, key, serialized);
      return;
    }

    if ((await client.hSetEx(this.namespace, [key, serialized], { expiration: { type: 'PX', value: ttlMs } })) !== 1) {
      throw new Error('Store entry could not be written.');
    }
  }

  /**
   * Refreshes a field's TTL with `HPEXPIRE` without rewriting its value, or checks existence with `HEXISTS`
   * when no TTL applies.
   *
   * @param entry - Key and optional TTL override in seconds.
   * @returns Whether the entry's TTL was refreshed, or whether it exists when no TTL applies.
   * @throws {RangeError} If the effective TTL is not positive and finite.
   */
  async touch({ key, ttlSeconds }: StoreTouchEntry): Promise<boolean> {
    const ttlMs = resolveTtlMs(ttlSeconds, this.options.ttlSeconds);
    const client = await this.client();

    if (ttlMs === undefined) {
      return toInteger(await client.hExists(this.namespace, key)) === 1;
    }

    return isSingleFieldRefreshed(await client.hpExpire(this.namespace, key, ttlMs));
  }

  /**
   * Lists live fields with `HKEYS` and refreshes their TTLs with one `HPEXPIRE` command.
   * A field that expires between the two commands is skipped.
   *
   * @param options - Optional TTL override in seconds.
   * @returns The number of fields refreshed, or the number of live fields when no TTL applies.
   * @throws {RangeError} If the effective TTL is not positive and finite.
   */
  async touchAll(options: StoreTouchAllOptions = {}): Promise<number> {
    const ttlMs = resolveTtlMs(options.ttlSeconds, this.options.ttlSeconds);
    const client = await this.client();
    const keys = await client.hKeys(this.namespace);

    if (keys.length === 0 || ttlMs === undefined) {
      return keys.length;
    }

    // HPEXPIRE replies per field: 1 = refreshed, -2 = no such field, or null when the hash does not exist.
    const replies = await client.hpExpire(this.namespace, keys, ttlMs);
    return (replies ?? []).filter((reply) => toInteger(reply) === 1).length;
  }

  /**
   * Deletes a hash field with `HDEL`; missing fields are ignored, and Redis removes
   * the hash when its last field is deleted.
   *
   * @param key - Entry key to delete.
   */
  async delete(key: string): Promise<void> {
    const client = await this.client();
    await client.hDel(this.namespace, key);
  }

  /** Unlinks this store's hash key in one command. */
  async clear(): Promise<void> {
    const client = await this.client();
    await client.unlink(this.namespace);
  }
}
