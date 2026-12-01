import type { Option } from 'effect';
import type { ReadonlyDeep } from 'type-fest';

/**
 * Namespaced key-value view scoped to one session. Values must be JSON-compatible;
 * `find()` returns a deeply readonly, frozen copy or `Option.none()` when missing or expired.
 */
export type SessionStorage<T> = {
  find(sessionId: string, key: string): Promise<Option.Option<ReadonlyDeep<T>>>;
  set(sessionId: string, key: string, value: T | ReadonlyDeep<T>): Promise<void>;
  delete(sessionId: string, key: string): Promise<void>;
  /**
   * Extends every live entry of this namespace for the session. Does nothing unless
   * `slidingTtl` is enabled: fixed-TTL caches keep their original expiry.
   */
  touchSession(sessionId: string): Promise<void>;
  /** Deletes every entry of this namespace for the session. */
  deleteSession(sessionId: string): Promise<void>;
};

export type SessionStorageOptions = {
  /** Optional TTL override in seconds for entries in this namespace; defaults to the session store TTL. */
  readonly ttlSeconds?: number;
  /**
   * When `true`, `find()` and `touchSession()` refresh entry TTLs. Defaults to `false`.
   * Enable for active multi-step flows that should stay alive across read-only requests
   * and repeated validation failures; leave disabled for caches of third-party service data.
   */
  readonly slidingTtl?: boolean;
  /**
   * The only key this namespace stores, such as `'current'`. When set, `set()` rejects other keys
   * and `touchSession()` refreshes that field directly instead of listing the hash fields first.
   * Leave unset for namespaces keyed at runtime, such as flow ids.
   */
  readonly fixedKey?: string;
};

/** Key used by namespaces that hold one entry per session; pass it as `fixedKey`. */
export const SINGLE_ENTRY_KEY = 'current';
