import type { CacheDriver, CreateDriverResult } from 'bentocache/types';

import type { RedisClient } from '~/.server/data/redis/redis-client';

/**
 * Structural subset satisfied by both RedisClientType and RedisSentinelType
 * without triggering private `_self` intersection conflicts on `scanIterator`.
 */
interface RedisDriverClient {
  get(key: string): Promise<string | null>;
  getDel(key: string): Promise<string | null>;
  set(key: string, value: string, options?: { PX?: number }): Promise<string | null>;
  unlink(keys: string | string[]): Promise<number>;
  scanIterator(options?: { MATCH?: string; COUNT?: number }): AsyncIterable<string[]>;
}

/**
 * Options for the BentoCache L2 driver backed by the application's node-redis client.
 */
export interface NodeRedisDriverOptions {
  /** The shared Redis client. The application owns its connection lifecycle. */
  connection: RedisClient;
  /** Optional key prefix used for this driver namespace. */
  prefix?: string;
}

/**
 * BentoCache L2 driver that stores serialized cache entries with node-redis.
 */
export class NodeRedisDriver implements CacheDriver<true> {
  readonly type = 'l2';

  private readonly client: RedisDriverClient;
  private readonly prefix: string;

  /**
   * Creates a driver for the given Redis connection and optional key prefix.
   *
   * @param options - The Redis client and key prefix.
   */
  constructor(options: NodeRedisDriverOptions) {
    this.client = options.connection;
    this.prefix = options.prefix ?? '';
  }

  private formatKey(key: string): string {
    return this.prefix ? `${this.prefix}:${key}` : key;
  }

  /**
   * Returns a driver whose keys are nested under the given namespace.
   *
   * @param namespace - The namespace appended to the current prefix.
   * @returns A namespaced driver sharing the same Redis client.
   */
  namespace(namespace: string): CacheDriver<true> {
    return new NodeRedisDriver({
      connection: this.client as RedisClient,
      prefix: this.formatKey(namespace),
    });
  }

  /**
   * Reads a serialized cache entry.
   *
   * @param key - The unprefixed cache key.
   * @returns The stored value, or `undefined` when absent.
   */
  async get(key: string): Promise<string | undefined> {
    const value = await this.client.get(this.formatKey(key));
    return value ?? undefined;
  }

  /**
   * Reads and deletes a serialized cache entry atomically.
   *
   * @param key - The unprefixed cache key.
   * @returns The removed value, or `undefined` when absent.
   */
  async pull(key: string): Promise<string | undefined> {
    const value = await this.client.getDel(this.formatKey(key));
    return value ?? undefined;
  }

  /**
   * Stores a serialized cache entry.
   *
   * @param key - The unprefixed cache key.
   * @param value - The serialized value.
   * @param ttl - Optional expiry in milliseconds; omitted or non-positive values do not expire.
   * @returns Whether Redis accepted the write.
   */
  async set(key: string, value: string, ttl?: number): Promise<boolean> {
    const fullKey = this.formatKey(key);
    const result = ttl !== undefined && ttl > 0 ? await this.client.set(fullKey, value, { PX: Math.ceil(ttl) }) : await this.client.set(fullKey, value);

    return result === 'OK';
  }

  /**
   * Deletes one cache entry.
   *
   * @param key - The unprefixed cache key.
   * @returns Whether an entry was deleted.
   */
  async delete(key: string): Promise<boolean> {
    const deletedCount = await this.client.unlink(this.formatKey(key));
    return deletedCount > 0;
  }

  /**
   * Deletes several cache entries.
   *
   * @param keys - The unprefixed cache keys.
   * @returns `true` for an empty list, otherwise whether any entry was deleted.
   */
  async deleteMany(keys: string[]): Promise<boolean> {
    if (keys.length === 0) {
      return true;
    }

    const formattedKeys = keys.map((key) => this.formatKey(key));
    const deletedCount = await this.client.unlink(formattedKeys);
    return deletedCount > 0;
  }

  /**
   * Deletes every key in this driver's namespace in batches.
   *
   * Without a prefix, this matches every key in the selected Redis database.
   */
  async clear(): Promise<void> {
    const pattern = this.prefix ? `${this.prefix}:*` : '*';
    const batch: string[] = [];

    for await (const keys of this.client.scanIterator({ MATCH: pattern, COUNT: 100 })) {
      batch.push(...keys);

      if (batch.length >= 100) {
        await this.client.unlink(batch.splice(0, batch.length));
      }
    }

    if (batch.length > 0) {
      await this.client.unlink(batch);
    }
  }

  /**
   * Leaves the shared Redis client open because the instance registry owns its lifecycle.
   */
  async disconnect(): Promise<void> {
    // Lifecycle managed by your ~/.server/utils/instance-registry singleton
  }
}

/**
 * Creates a BentoCache driver registration for {@link NodeRedisDriver}.
 *
 * @param options - The Redis client and optional key prefix.
 * @returns A BentoCache driver factory result.
 */
export function nodeRedisDriver(options: NodeRedisDriverOptions): CreateDriverResult<NodeRedisDriver> {
  return {
    options,
    factory: (config) => new NodeRedisDriver(config),
  };
}
