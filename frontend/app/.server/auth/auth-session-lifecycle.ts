import { Option } from 'effect';

import type { Session } from '~/.server/web/session';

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

export interface AuthSessionTimeCheckArgs {
  readonly session: Session;
  readonly nowMs: number;
}

/**
 * Tier 2 check: returns true when stored `idTokenExpiresAt` has elapsed (WP-02-M4b Section 9.2).
 * Unused `access_token` expiry does not terminate the session because CDCP only calls AccountMapper at callback
 * and refresh tokens are not exchanged on GET requests.
 */
export function areAuthSessionTokensExpired({ session, nowMs }: AuthSessionTimeCheckArgs): boolean {
  const idTokenExpiresAt = session.find('idTokenExpiresAt');
  return Option.isSome(idTokenExpiresAt) && nowMs >= idTokenExpiresAt.value;
}

/** Tier 3 check: returns true when immutable `authCeilingAt` has been reached. */
export function isAuthSessionCeilingReached({ session, nowMs }: AuthSessionTimeCheckArgs): boolean {
  const ceilingAt = session.find('authCeilingAt');
  return Option.isSome(ceilingAt) && nowMs >= ceilingAt.value;
}
