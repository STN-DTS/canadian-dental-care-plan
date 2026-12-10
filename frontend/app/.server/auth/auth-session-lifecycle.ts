import { ATTR_ERROR_TYPE } from '@opentelemetry/semantic-conventions';
import { ATTR_SESSION_ID } from '@opentelemetry/semantic-conventions/incubating';
import { Option } from 'effect';

import type { AuthIdToken } from '~/.server/auth/auth-contracts';
import type { AuthSessionIndex } from '~/.server/auth/auth-session-index';
import type { Logger } from '~/.server/logging';
import type { Session } from '~/.server/web/session';

const MAX_ACTIVITY_WRITE_INTERVAL_MS = 60_000;
export const AUTH_SESSION_INDEX_TOUCH_INTERVAL_MS = 15 * 60 * 1000;

export interface CalculateAuthSessionCeilingArgs {
  readonly loginTimeMs: number;
  readonly maxLifetimeSeconds: number;
  readonly authTimeMs?: number;
  readonly idTokenExpiresAtMs?: number;
  readonly preserveOriginalId?: boolean;
  readonly previousAuthCeilingAtMs?: number;
}

/**
 * Computes the immutable absolute session ceiling (`authCeilingAt`) for an OIDC session:
 * `min(authAnchor + maxLifetime, initial id_token exp)` where `authAnchor = min(loginTime, auth_time)`.
 *
 * When `auth_time` is absent during a same-user `preserveOriginalId` re-authentication and the prior
 * ceiling is still in the future, clamps to the prior ceiling so silent SSO cannot extend it indefinitely.
 */
export function calculateAuthSessionCeiling({ loginTimeMs, maxLifetimeSeconds, authTimeMs, idTokenExpiresAtMs, preserveOriginalId = false, previousAuthCeilingAtMs }: CalculateAuthSessionCeilingArgs): number {
  const authAnchorMs = authTimeMs !== undefined ? Math.min(loginTimeMs, authTimeMs) : loginTimeMs;
  const maxCeilingAt = authAnchorMs + maxLifetimeSeconds * 1000;
  let ceilingAt = idTokenExpiresAtMs !== undefined ? Math.min(maxCeilingAt, idTokenExpiresAtMs) : maxCeilingAt;

  if (preserveOriginalId && authTimeMs === undefined && previousAuthCeilingAtMs !== undefined && previousAuthCeilingAtMs > loginTimeMs) {
    ceilingAt = Math.min(ceilingAt, previousAuthCeilingAtMs);
  }

  return ceilingAt;
}

/** Tier 1 check: returns true when elapsed idle time since `authLastActivityAt` exceeds `idleTimeoutMs`. */
export function isAuthSessionIdleExpired(session: Session, nowMs: number, idleTimeoutMs: number): boolean {
  const lastActivityAt = session.find('authLastActivityAt');
  return Option.isSome(lastActivityAt) && nowMs - lastActivityAt.value > idleTimeoutMs;
}

/** Tier 2 check: returns true when stored `idTokenExpiresAt` or `accessTokenExpiresAt` has elapsed. */
export function areAuthSessionTokensExpired(session: Session, nowMs: number): boolean {
  const idTokenExpiresAt = session.find('idTokenExpiresAt');

  if (Option.isSome(idTokenExpiresAt) && nowMs >= idTokenExpiresAt.value) {
    return true;
  }

  const accessTokenExpiresAt = session.find('accessTokenExpiresAt');
  return Option.isSome(accessTokenExpiresAt) && nowMs >= accessTokenExpiresAt.value;
}

/** Tier 3 check: returns true when immutable `authCeilingAt` has been reached. */
export function isAuthSessionCeilingReached(session: Session, nowMs: number): boolean {
  const ceilingAt = session.find('authCeilingAt');
  return Option.isSome(ceilingAt) && nowMs >= ceilingAt.value;
}

/**
 * Returns true when `authLastActivityAt` should be updated in the session.
 * Throttles writes to `min(60s, idleTimeoutMs / 2)` so routine GETs preserve Express `resave: false`
 * without losing activity accuracy on short configured idle timeouts.
 */
export function shouldRefreshAuthActivity(session: Session, nowMs: number, idleTimeoutMs: number): boolean {
  const lastActivityAt = session.find('authLastActivityAt');

  if (Option.isNone(lastActivityAt)) {
    return true;
  }

  const writeIntervalMs = Math.min(MAX_ACTIVITY_WRITE_INTERVAL_MS, Math.floor(idleTimeoutMs / 2));
  return nowMs - lastActivityAt.value >= writeIntervalMs;
}

export interface TouchAuthSessionIndexArgs {
  readonly authSessionIndex?: AuthSessionIndex;
  readonly session: Session;
  readonly idToken: Pick<AuthIdToken, 'sub' | 'sid'>;
  readonly nowMs: number;
  readonly log: Logger;
  /** Minimum interval between index touches in ms (`0` always touches). */
  readonly throttleMs?: number;
}

/**
 * Best-effort refresh of the back-channel logout reverse-index TTL for an active session,
 * updating `authSessionIndexTouchedAt` when the touch succeeds.
 */
export async function touchAuthSessionIndexSafely({ authSessionIndex, session, idToken, nowMs, log, throttleMs = 0 }: TouchAuthSessionIndexArgs): Promise<void> {
  if (!authSessionIndex) {
    return;
  }

  if (throttleMs > 0) {
    const lastTouchedAt = Option.getOrElse(session.find('authSessionIndexTouchedAt'), () => 0);

    if (nowMs - lastTouchedAt < throttleMs) {
      return;
    }
  }

  try {
    await authSessionIndex.touchSession({
      sessionId: session.id,
      sub: idToken.sub,
      ...(idToken.sid ? { sid: idToken.sid } : {}),
    });
    session.set('authSessionIndexTouchedAt', nowMs);
  } catch {
    log.warn('Failed to refresh back-channel logout index TTL', {
      [ATTR_ERROR_TYPE]: 'auth_session_index_touch_failed',
      [ATTR_SESSION_ID]: session.id,
    });
  }
}
