import { Option } from 'effect';

import type { Session } from '~/.server/web/session';

const MAX_ACTIVITY_WRITE_INTERVAL_MS = 60_000;

export interface CalculateIsamsSessionCeilingArgs {
  readonly loginTimeMs: number;
  readonly maxLifetimeSeconds: number;
  readonly authTimeMs?: number;
  readonly idTokenExpiresAtMs?: number;
  readonly preserveOriginalId?: boolean;
  readonly previousAuthCeilingAtMs?: number;
}

/**
 * Computes the immutable absolute session ceiling (`authCeilingAt`) for an iSAMS session:
 * `min(authAnchor + maxLifetime, initial id_token exp)` where `authAnchor = min(loginTime, auth_time)`.
 *
 * When `auth_time` is absent during a same-user `preserveOriginalId` re-authentication and the prior
 * ceiling is still in the future, clamps to the prior ceiling so silent SSO cannot extend it indefinitely.
 */
export function calculateIsamsSessionCeiling({ loginTimeMs, maxLifetimeSeconds, authTimeMs, idTokenExpiresAtMs, preserveOriginalId = false, previousAuthCeilingAtMs }: CalculateIsamsSessionCeilingArgs): number {
  const authAnchorMs = authTimeMs !== undefined ? Math.min(loginTimeMs, authTimeMs) : loginTimeMs;
  const maxCeilingAt = authAnchorMs + maxLifetimeSeconds * 1000;
  let ceilingAt = idTokenExpiresAtMs !== undefined ? Math.min(maxCeilingAt, idTokenExpiresAtMs) : maxCeilingAt;

  if (preserveOriginalId && authTimeMs === undefined && previousAuthCeilingAtMs !== undefined && previousAuthCeilingAtMs > loginTimeMs) {
    ceilingAt = Math.min(ceilingAt, previousAuthCeilingAtMs);
  }

  return ceilingAt;
}

/** Tier 1 check: returns true when elapsed idle time since `authLastActivityAt` exceeds `idleTimeoutMs`. */
export function isIsamsSessionIdleExpired(session: Session, nowMs: number, idleTimeoutMs: number): boolean {
  const lastActivityAt = session.find('authLastActivityAt');
  return Option.isSome(lastActivityAt) && nowMs - lastActivityAt.value > idleTimeoutMs;
}

/** Tier 2 check: returns true when stored `idTokenExpiresAt` or `accessTokenExpiresAt` has elapsed. */
export function areIsamsSessionTokensExpired(session: Session, nowMs: number): boolean {
  const idTokenExpiresAt = session.find('idTokenExpiresAt');

  if (Option.isSome(idTokenExpiresAt) && nowMs >= idTokenExpiresAt.value) {
    return true;
  }

  const accessTokenExpiresAt = session.find('accessTokenExpiresAt');
  return Option.isSome(accessTokenExpiresAt) && nowMs >= accessTokenExpiresAt.value;
}

/** Tier 3 check: returns true when immutable `authCeilingAt` has been reached. */
export function isIsamsSessionCeilingReached(session: Session, nowMs: number): boolean {
  const ceilingAt = session.find('authCeilingAt');
  return Option.isSome(ceilingAt) && nowMs >= ceilingAt.value;
}

/**
 * Returns true when `authLastActivityAt` should be updated in the session.
 * Throttles writes to `min(60s, idleTimeoutMs / 2)` so routine GETs preserve Express `resave: false`
 * without losing activity accuracy on short configured idle timeouts.
 */
export function shouldRefreshIsamsActivity(session: Session, nowMs: number, idleTimeoutMs: number): boolean {
  const lastActivityAt = session.find('authLastActivityAt');

  if (Option.isNone(lastActivityAt)) {
    return true;
  }

  const writeIntervalMs = Math.min(MAX_ACTIVITY_WRITE_INTERVAL_MS, Math.floor(idleTimeoutMs / 2));
  return nowMs - lastActivityAt.value >= writeIntervalMs;
}
