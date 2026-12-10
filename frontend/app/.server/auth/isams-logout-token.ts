import { ERROR_TYPE_VALUE_OTHER } from '@opentelemetry/semantic-conventions';
import { Result } from 'effect';
import { createLocalJWKSet, errors as joseErrors, jwtVerify } from 'jose';
import type { JSONWebKeySet } from 'jose';

import type { VerifiedBackchannelLogoutToken } from '~/.server/auth/auth-client';

export const BACKCHANNEL_LOGOUT_EVENT_URI = 'http://schemas.openid.net/event/backchannel-logout';
export const MAX_LOGOUT_TOKEN_AGE_SECONDS = 300;

const ALLOWED_LOGOUT_TOKEN_ALGORITHMS = ['RS256'];
const ALLOWED_LOGOUT_TOKEN_TYPES = new Set(['logout+jwt', 'application/logout+jwt', 'jwt', 'application/jwt']);
const MAX_LOGOUT_TOKEN_LENGTH = 16_384;
const JOSE_ERROR_CODE = /^ERR_[A-Z0-9_]+$/;

export type VerifyIsamsLogoutTokenArgs = {
  readonly logoutToken: string;
  readonly jwks: JSONWebKeySet;
  readonly expectedIssuer: string;
  readonly expectedAudience: string;
  readonly clockToleranceSeconds: number;
  readonly maxAgeSeconds?: number;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isAllowedLogoutTokenType(typ: unknown): boolean {
  if (typ === undefined) {
    return true;
  }

  return typeof typ === 'string' && ALLOWED_LOGOUT_TOKEN_TYPES.has(typ.toLowerCase());
}

function joseErrorReason(error: unknown): string {
  if (error instanceof joseErrors.JOSEError && JOSE_ERROR_CODE.test(error.code)) {
    return error.code;
  }

  return ERROR_TYPE_VALUE_OTHER;
}

export function isWellFormedCompactJws(token: string): boolean {
  return Boolean(token) && token.length <= MAX_LOGOUT_TOKEN_LENGTH && !/\s/.test(token) && token.split('.').length === 3;
}

/**
 * Verifies an OIDC Back-Channel Logout 1.0 `logout_token` JWS against the issuer's JWKS.
 *
 * Enforces:
 * - Compact 3-segment JWS signed with `RS256` (no `alg: none` or symmetric algorithms)
 * - Optional `typ` header restricted to `logout+jwt` or `JWT`
 * - `iss` and single-audience `aud` match the configured issuer and client ID
 * - `exp` is present and valid (OIDC Back-Channel Logout 1.0 Section 2.4)
 * - `iat` is a finite numeric timestamp within `[now - maxAge - skew, now + skew]`
 * - `jti` is a non-empty string
 * - `events` contains `"http://schemas.openid.net/event/backchannel-logout": {}`
 * - `nonce` is absent
 * - At least one of `sid` or `sub` is a non-empty string
 */
export async function verifyIsamsLogoutToken({
  logoutToken,
  jwks,
  expectedIssuer,
  expectedAudience,
  clockToleranceSeconds,
  maxAgeSeconds = MAX_LOGOUT_TOKEN_AGE_SECONDS,
}: VerifyIsamsLogoutTokenArgs): Promise<Result.Result<VerifiedBackchannelLogoutToken, string>> {
  if (!isWellFormedCompactJws(logoutToken)) {
    return Result.fail('logout_token_malformed');
  }

  const nowMs = Temporal.Now.instant().epochMilliseconds;
  const nowSeconds = nowMs / 1000;

  let protectedHeader: { typ?: string };
  let payload: Record<string, unknown>;

  try {
    const verified = await jwtVerify(logoutToken, createLocalJWKSet(jwks), {
      algorithms: ALLOWED_LOGOUT_TOKEN_ALGORITHMS,
      issuer: expectedIssuer,
      audience: expectedAudience,
      clockTolerance: clockToleranceSeconds,
      currentDate: new Date(nowMs),
    });
    protectedHeader = verified.protectedHeader;
    payload = verified.payload;
  } catch (error) {
    return Result.fail(joseErrorReason(error));
  }

  if (!isAllowedLogoutTokenType(protectedHeader.typ)) {
    return Result.fail('logout_token_typ_invalid');
  }

  if ('nonce' in payload) {
    return Result.fail('logout_token_nonce_present');
  }

  // Reject untrusted multi-audience logout tokens (OIDC BCL 1.0 tokens have no `azp` claim).
  const isSingleExpectedAudience = payload.aud === expectedAudience || (Array.isArray(payload.aud) && payload.aud.length === 1 && payload.aud[0] === expectedAudience);

  if (!isSingleExpectedAudience) {
    return Result.fail('logout_token_aud_invalid');
  }

  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) {
    return Result.fail('logout_token_exp_missing');
  }

  if (typeof payload.iat !== 'number' || !Number.isFinite(payload.iat)) {
    return Result.fail('logout_token_iat_missing');
  }

  if (payload.iat > nowSeconds + clockToleranceSeconds) {
    return Result.fail('logout_token_iat_in_future');
  }

  if (nowSeconds - payload.iat > maxAgeSeconds + clockToleranceSeconds) {
    return Result.fail('logout_token_iat_expired');
  }

  if (!isNonEmptyString(payload.jti)) {
    return Result.fail('logout_token_jti_missing');
  }

  if (!isPlainObject(payload.events) || !isPlainObject(payload.events[BACKCHANNEL_LOGOUT_EVENT_URI])) {
    return Result.fail('logout_token_events_invalid');
  }

  if ('sid' in payload && payload.sid !== undefined && !isNonEmptyString(payload.sid)) {
    return Result.fail('logout_token_sid_invalid');
  }

  if ('sub' in payload && payload.sub !== undefined && !isNonEmptyString(payload.sub)) {
    return Result.fail('logout_token_sub_invalid');
  }

  const sid = isNonEmptyString(payload.sid) ? payload.sid : undefined;
  const sub = isNonEmptyString(payload.sub) ? payload.sub : undefined;

  if (!sid && !sub) {
    return Result.fail('logout_token_subject_and_sid_missing');
  }

  return Result.succeed({
    jti: payload.jti,
    iat: payload.iat,
    ...(sid ? { sid } : {}),
    ...(sub ? { sub } : {}),
    // Cover the full `[iat - skew, iat + maxAge + skew]` acceptance window even when `iat` is future-skewed by `+skew`.
    dedupTtlSeconds: maxAgeSeconds + 2 * clockToleranceSeconds,
  });
}
