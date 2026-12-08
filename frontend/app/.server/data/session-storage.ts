import { Option } from 'effect';
import type { ReadonlyDeep } from 'type-fest';

import type { Session } from '~/.server/web/session';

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
   * `storageType` is `'sliding'`: fixed-TTL caches keep their original expiry.
   */
  touchSession(sessionId: string): Promise<void>;
  /** Deletes every entry of this namespace for the session. */
  deleteSession(sessionId: string): Promise<void>;
};

type BaseSessionStorageOptions = {
  /**
   * The only key this namespace stores, such as `'current'`. When set, `set()` rejects other keys
   * and `touchSession()` refreshes that field directly instead of listing the hash fields first.
   * Leave unset for namespaces keyed at runtime, such as flow ids.
   */
  readonly fixedKey?: string;
};

/**
 * Sliding-TTL options for active multi-step flows. Entries use the session store TTL and are
 * refreshed on every successful `find()` and on `touchSession()`.
 */
export type SlidingSessionStorageOptions = BaseSessionStorageOptions & {
  readonly storageType: 'sliding';
};

/**
 * Fixed-TTL options for per-session caches of third-party data. Entries expire on a fixed TTL
 * (defaulting to the session store TTL) and are not refreshed by reads or `touchSession()`.
 */
export type FixedSessionStorageOptions = BaseSessionStorageOptions & {
  readonly storageType: 'fixed';
  /** Optional TTL override in seconds for entries in this namespace; defaults to the session store TTL. */
  readonly ttlSeconds?: number;
};

export type SessionStorageOptions = SlidingSessionStorageOptions | FixedSessionStorageOptions;

/** Key used by namespaces that hold one entry per session; pass it as `fixedKey`. */
export const SINGLE_ENTRY_KEY = 'current';

/** 5% clock-drift allowance applied to Express sessions and session storage TTLs. */
const SESSION_TTL_DRIFT_MULTIPLIER = 1.05;

/**
 * Computes a whole-second session TTL with the shared 5% clock-drift allowance
 * and an optional non-negative offset, keeping Express sessions and session-scoped
 * storage aligned.
 *
 * @param expiresSeconds - Base session lifetime in seconds (`SESSION_EXPIRES_SECONDS`).
 * @param offsetSeconds - Optional non-negative extra lifetime in seconds (defaults to `0`).
 * @returns Whole seconds rounded up.
 * @throws {RangeError} If the inputs or resulting TTL are not valid.
 */
export function calculateSessionTtlSeconds(expiresSeconds: number, offsetSeconds = 0): number {
  if (!Number.isFinite(expiresSeconds) || expiresSeconds <= 0) {
    throw new RangeError('Session TTL must resolve to a positive safe integer of seconds.');
  }

  if (!Number.isFinite(offsetSeconds) || offsetSeconds < 0) {
    throw new RangeError('Session TTL offset must be a non-negative finite number of seconds.');
  }

  const ttl = Math.ceil(expiresSeconds * SESSION_TTL_DRIFT_MULTIPLIER) + Math.ceil(offsetSeconds);

  if (!Number.isSafeInteger(ttl) || ttl <= 0) {
    throw new RangeError('Session TTL must resolve to a positive safe integer of seconds.');
  }

  return ttl;
}

/**
 * Returns the storage namespace owner ID for `session`.
 *
 * Uses `originalId` after same-user re-authentication; otherwise uses `session.id`
 * directly so unauthenticated and first-login sessions stay 1-to-1 with their
 * Express session ID.
 */
export function getSessionStorageId(session: Session): string {
  const originalId = session.find('originalId');
  return Option.isOption(originalId) ? Option.getOrElse(originalId, () => session.id) : session.id;
}
