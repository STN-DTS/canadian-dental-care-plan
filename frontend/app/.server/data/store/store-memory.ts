import { Option } from 'effect';
import type { ReadonlyDeep } from 'type-fest';

import type { JsonValue, MemoryStoreOptions, Store, StoreEntry, StoreFindOptions, StoreTouchAllOptions, StoreTouchEntry } from '~/.server/data/store/store';
import { deserializeStoreValue, resolveExtendTtlMs, resolveTtlMs } from '~/.server/data/store/store-internals';

const DEFAULT_MAX_SIZE = 1000;

type MemoryEntry = {
  /** Scope owning this entry, used to index per-scope clears and touches. */
  readonly scope: string;
  /** Serialized JSON so callers never share mutable references with the store. */
  readonly value: string;
  /** Epoch milliseconds; `undefined` never expires. */
  readonly expiresAt?: number;
};

type MemoryStoreState = {
  readonly entries: Map<string, MemoryEntry>;
  readonly scopeKeys: Map<string, Set<string>>;
  readonly maxSize: number;
};

function isExpired(entry: MemoryEntry, now: number): boolean {
  return entry.expiresAt !== undefined && entry.expiresAt <= now;
}

/**
 * In-process {@link Store} for local development and tests.
 *
 * Entries are kept in a bounded LRU (`Map` insertion order) and expire when `expiresAt` reaches the current
 * `Temporal.Instant`, matching Redis expiry semantics. Scoped child stores share the parent's bounded LRU
 * capacity while keeping their keys isolated.
 */
export class MemoryStore<T extends JsonValue> implements Store<T> {
  private readonly state: MemoryStoreState;
  private readonly options: MemoryStoreOptions;
  private readonly scopePrefix: string;

  /**
   * Creates a memory store with an optional default TTL and entry limit.
   *
   * @param options - Store defaults; `maxSize` defaults to 1000 entries.
   * @throws {RangeError} If `maxSize` is not a positive safe integer.
   */
  constructor(options: MemoryStoreOptions, shared?: { state: MemoryStoreState; scopePrefix: string }) {
    this.options = options;

    if (shared) {
      this.state = shared.state;
      this.scopePrefix = shared.scopePrefix;
      return;
    }

    const maxSize = options.maxSize ?? DEFAULT_MAX_SIZE;

    if (!Number.isSafeInteger(maxSize) || maxSize < 1) {
      throw new RangeError('Store maxSize must be a positive safe integer.');
    }

    this.state = {
      entries: new Map(),
      scopeKeys: new Map(),
      maxSize,
    };
    this.scopePrefix = '';
  }

  private internalKey(key: string): string {
    return `${this.scopePrefix.length}:${this.scopePrefix}:${key}`;
  }

  private removeInternal(internalKey: string): void {
    const entry = this.state.entries.get(internalKey);

    if (!entry) {
      return;
    }

    this.state.entries.delete(internalKey);
    const keys = this.state.scopeKeys.get(entry.scope);

    if (keys) {
      keys.delete(internalKey);

      if (keys.size === 0) {
        this.state.scopeKeys.delete(entry.scope);
      }
    }
  }

  /**
   * Retrieves an entry without changing its LRU position and removes it if expired.
   */
  private getLiveEntry(internalKey: string): Option.Option<MemoryEntry> {
    const entry = Option.fromUndefinedOr(this.state.entries.get(internalKey));

    if (Option.isNone(entry)) {
      return entry;
    }

    if (isExpired(entry.value, Temporal.Now.instant().epochMilliseconds)) {
      this.removeInternal(internalKey);
      return Option.none();
    }

    return entry;
  }

  /**
   * Marks an entry as most recently used. When over capacity, removes expired entries
   * before evicting the least recently used live entries.
   */
  private writeInternal(internalKey: string, entry: MemoryEntry): void {
    this.state.entries.delete(internalKey);
    this.state.entries.set(internalKey, entry);

    let keys = this.state.scopeKeys.get(entry.scope);

    if (!keys) {
      keys = new Set();
      this.state.scopeKeys.set(entry.scope, keys);
    }

    keys.add(internalKey);

    if (this.state.entries.size <= this.state.maxSize) {
      return;
    }

    const now = Temporal.Now.instant().epochMilliseconds;

    for (const [existingKey, existingEntry] of this.state.entries) {
      if (isExpired(existingEntry, now)) {
        this.removeInternal(existingKey);
      }
    }

    for (const oldestKey of this.state.entries.keys()) {
      if (this.state.entries.size <= this.state.maxSize) {
        break;
      }

      this.removeInternal(oldestKey);
    }
  }

  private static expiresAt(ttlMs: number | undefined): number | undefined {
    return ttlMs === undefined ? undefined : Temporal.Now.instant().epochMilliseconds + ttlMs;
  }

  /**
   * Returns a lightweight child store sharing this store's bounded LRU capacity under a child scope.
   *
   * @param name - Non-empty child scope segment.
   * @throws {RangeError} If the scope name is empty.
   */
  scope(name: string): Store<T> {
    if (name === '') {
      throw new RangeError('Store scope must not be empty.');
    }

    const scopePrefix = this.scopePrefix === '' ? name : `${this.scopePrefix}:${name}`;
    return new MemoryStore<T>(this.options, { state: this.state, scopePrefix });
  }

  /**
   * Reads a live entry and marks it as most recently used. An optional TTL extension
   * updates its expiry without changing the serialized value.
   *
   * @param key - The entry key.
   * @param options - Optional TTL extension, using the store default when `extendTtl` is `true`.
   * @returns `Option.none()` if missing or expired, otherwise a deeply immutable value, including `null`.
   * @throws {RangeError} If the effective extension TTL is not positive and finite.
   */
  async find(key: string, options?: StoreFindOptions): Promise<Option.Option<ReadonlyDeep<T>>> {
    const extendTtlMs = resolveExtendTtlMs(options?.extendTtl, this.options.ttlSeconds);
    const internalKey = this.internalKey(key);
    const entry = this.getLiveEntry(internalKey);

    if (Option.isNone(entry)) {
      return await Promise.resolve(Option.none());
    }

    const liveEntry = entry.value;
    this.writeInternal(internalKey, extendTtlMs === undefined ? liveEntry : { scope: liveEntry.scope, value: liveEntry.value, expiresAt: MemoryStore.expiresAt(extendTtlMs) });
    return Option.some(deserializeStoreValue<T>(liveEntry.value));
  }

  /**
   * Writes an entry, marking it as most recently used. An entry TTL overrides the store default.
   * Capacity pressure can evict other entries before their TTL expires.
   *
   * @param entry - Key, JSON value, and optional TTL override in seconds.
   * @throws {RangeError} If the effective TTL is not positive and finite.
   */
  async set({ key, value, ttlSeconds }: StoreEntry<T>): Promise<void> {
    const ttlMs = resolveTtlMs(ttlSeconds, this.options.ttlSeconds);
    this.writeInternal(this.internalKey(key), { scope: this.scopePrefix, value: JSON.stringify(value), expiresAt: MemoryStore.expiresAt(ttlMs) });
    await Promise.resolve();
  }

  private touchInternal(internalKey: string, ttlMs: number | undefined): boolean {
    const entry = this.getLiveEntry(internalKey);

    if (Option.isNone(entry)) {
      return false;
    }

    const liveEntry = entry.value;

    if (ttlMs === undefined) {
      return true;
    }

    this.writeInternal(internalKey, { scope: liveEntry.scope, value: liveEntry.value, expiresAt: MemoryStore.expiresAt(ttlMs) });
    return true;
  }

  /**
   * Refreshes a live entry's TTL without changing its serialized value. A successful refresh
   * marks the entry as most recently used; an existence check without a TTL does not.
   *
   * @param entry - Key and optional TTL override in seconds.
   * @returns Whether the entry's TTL was refreshed, or whether it exists when no TTL applies.
   * @throws {RangeError} If the effective TTL is not positive and finite.
   */
  async touch({ key, ttlSeconds }: StoreTouchEntry): Promise<boolean> {
    const ttlMs = resolveTtlMs(ttlSeconds, this.options.ttlSeconds);
    return await Promise.resolve(this.touchInternal(this.internalKey(key), ttlMs));
  }

  /**
   * Refreshes every live entry in this scope without changing serialized values.
   *
   * @param options - Optional TTL override in seconds.
   * @returns The number of entries refreshed, or the number of live entries when no TTL applies.
   * @throws {RangeError} If the effective TTL is not positive and finite.
   */
  async touchAll(options: StoreTouchAllOptions = {}): Promise<number> {
    const ttlMs = resolveTtlMs(options.ttlSeconds, this.options.ttlSeconds);
    const keys = [...(this.state.scopeKeys.get(this.scopePrefix) ?? [])];
    let touched = 0;

    for (const internalKey of keys) {
      if (this.touchInternal(internalKey, ttlMs)) {
        touched++;
      }
    }

    return await Promise.resolve(touched);
  }

  /**
   * Deletes an entry, ignoring a key that is not present.
   *
   * @param key - Entry key to delete.
   */
  async delete(key: string): Promise<void> {
    this.removeInternal(this.internalKey(key));
    await Promise.resolve();
  }

  /** Deletes all entries in this scope. */
  async clear(): Promise<void> {
    const keys = [...(this.state.scopeKeys.get(this.scopePrefix) ?? [])];

    for (const internalKey of keys) {
      this.removeInternal(internalKey);
    }

    await Promise.resolve();
  }
}
