import { EventEmitter } from 'node:events';
import { vi } from 'vitest';

type FakeRedisHashExpiration = { expiration: { type: 'PX'; value: number } };
type FakeRedisHashField = { value: string; expiresAt?: number };

/**
 * In-memory test double for `node-redis` implementing hashes with per-field TTLs
 * (`HSETEX`, `HGETEX`, `HPEXPIRE`, `HDEL`, `HKEYS`, `HEXISTS`, `UNLINK`) for
 * RedisStore and session-storage unit tests.
 */
export class FakeRedisClient extends EventEmitter {
  readonly isOpen = true;
  readonly isReady = true;
  readonly connect = vi.fn();
  readonly values = new Map<string, string>();
  readonly hashes = new Map<string, Map<string, FakeRedisHashField>>();

  private removeKey(key: string): number {
    const removedHash = this.hashes.delete(key);
    return this.values.delete(key) || removedHash ? 1 : 0;
  }

  /** Returns the live fields of a hash, removing expired fields and empty hashes. */
  liveHash(key: string): Map<string, FakeRedisHashField> | undefined {
    if (this.values.has(key)) {
      throw new Error('WRONGTYPE Operation against a key holding the wrong kind of value');
    }

    const hash = this.hashes.get(key);

    if (!hash) {
      return undefined;
    }

    for (const [field, { expiresAt }] of hash) {
      if (expiresAt !== undefined && expiresAt <= Date.now()) {
        hash.delete(field);
      }
    }

    if (hash.size === 0) {
      this.hashes.delete(key);
      return undefined;
    }

    return hash;
  }

  private writeField(key: string, field: string, value: string, expiresAt?: number): void {
    const hash = this.liveHash(key) ?? new Map<string, FakeRedisHashField>();
    hash.set(field, { value, expiresAt });
    this.hashes.set(key, hash);
  }

  private applyHpExpire(key: string, fields: string | string[], ms: number): number[] | null {
    const hash = this.liveHash(key);

    if (!hash) {
      return null;
    }

    const fieldList = Array.isArray(fields) ? fields : [fields];
    const nextExpiresAt = Date.now() + ms;

    return fieldList.map((field) => {
      const entry = hash.get(field);

      if (!entry) {
        return -2;
      }

      entry.expiresAt = nextExpiresAt;
      return 1;
    });
  }

  readonly hExists = vi.fn(async (key: string, field: string) => await Promise.resolve(this.liveHash(key)?.has(field) ? 1 : 0));
  readonly hGet = vi.fn(async (key: string, field: string) => await Promise.resolve(this.liveHash(key)?.get(field)?.value ?? null));
  readonly hGetEx = vi.fn(async (key: string, field: string, options: FakeRedisHashExpiration) => {
    const entry = this.liveHash(key)?.get(field);

    if (entry) {
      entry.expiresAt = Date.now() + options.expiration.value;
    }

    return await Promise.resolve([entry?.value ?? null]);
  });
  readonly hSet = vi.fn(async (key: string, field: string, value: string) => {
    const existed = this.liveHash(key)?.has(field) ?? false;
    this.writeField(key, field, value);
    return await Promise.resolve(existed ? 0 : 1);
  });
  readonly hSetEx = vi.fn(async (key: string, [field, value]: [string, string], options: FakeRedisHashExpiration) => {
    this.writeField(key, field, value, Date.now() + options.expiration.value);
    return await Promise.resolve(1);
  });
  readonly hDel = vi.fn(async (key: string, fields: string | string[]) => {
    const hash = this.liveHash(key);
    const fieldList = Array.isArray(fields) ? fields : [fields];
    const removed = fieldList.filter((field) => hash?.delete(field)).length;

    if (hash?.size === 0) {
      this.hashes.delete(key);
    }

    return await Promise.resolve(removed);
  });
  readonly hKeys = vi.fn(async (key: string) => await Promise.resolve([...(this.liveHash(key)?.keys() ?? [])]));
  readonly hpExpire = vi.fn(async (key: string, fields: string | string[], ms: number) => await Promise.resolve(this.applyHpExpire(key, fields, ms)));
  readonly set = vi.fn(async (key: string, value: string) => {
    this.values.set(key, value);
    return await Promise.resolve('OK');
  });
  readonly unlink = vi.fn(async (keys: string | string[]) => await Promise.resolve((Array.isArray(keys) ? keys : [keys]).reduce((removed, key) => removed + this.removeKey(key), 0)));
}
