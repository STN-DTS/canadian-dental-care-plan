import { Result } from 'effect';
import { SignJWT, exportJWK } from 'jose';
import type { JWK } from 'jose';
import { createPrivateKey, generateKeyPairSync } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

import { BACKCHANNEL_LOGOUT_EVENT_URI, MAX_LOGOUT_TOKEN_AGE_SECONDS, verifyIsamsLogoutToken } from '~/.server/auth/isams-logout-token';

const ISSUER = 'https://isams.example.test/oauth2';
const CLIENT_ID = 'cdcp-client';
const CLOCK_TOLERANCE_SECONDS = 30;
const FIXED_NOW = Temporal.Instant.from('2026-07-01T12:00:00Z');
const FIXED_NOW_SECONDS = Math.floor(FIXED_NOW.epochMilliseconds / 1000);

const issuerKeys = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

const attackerKeys = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

const issuerPublicJwk: JWK = {
  ...(await exportJWK(createPrivateKey(issuerKeys.privateKey))),
  kid: 'issuer-key-1',
  use: 'sig',
  alg: 'RS256',
};
delete issuerPublicJwk.d;
delete issuerPublicJwk.p;
delete issuerPublicJwk.q;
delete issuerPublicJwk.dp;
delete issuerPublicJwk.dq;
delete issuerPublicJwk.qi;

async function signLogoutToken(payloadOverrides: Record<string, unknown> = {}, headerOverrides: { alg?: string; kid?: string; typ?: string | undefined } = {}, signingKeyPem: string = issuerKeys.privateKey): Promise<string> {
  const payload: Record<string, unknown> = {
    iss: ISSUER,
    aud: CLIENT_ID,
    exp: FIXED_NOW_SECONDS + 300,
    iat: FIXED_NOW_SECONDS,
    jti: 'jti-12345',
    sid: 'sid-abc',
    sub: 'user-123',
    events: {
      [BACKCHANNEL_LOGOUT_EVENT_URI]: {},
    },
    ...payloadOverrides,
  };

  for (const [key, value] of Object.entries(payload)) {
    if (value === undefined) {
      delete payload[key];
    }
  }

  const header: Record<string, string> = {
    alg: headerOverrides.alg ?? 'RS256',
    kid: headerOverrides.kid ?? 'issuer-key-1',
  };

  if ('typ' in headerOverrides) {
    if (headerOverrides.typ !== undefined) {
      header.typ = headerOverrides.typ;
    }
  } else {
    header.typ = 'logout+jwt';
  }

  return await new SignJWT(payload).setProtectedHeader(header as { alg: string; kid?: string; typ?: string }).sign(createPrivateKey(signingKeyPem));
}

describe('verifyIsamsLogoutToken', () => {
  it('accepts a valid RS256 logout_token with sid, sub, and typ=logout+jwt', async () => {
    vi.useFakeTimers({ now: FIXED_NOW });
    const token = await signLogoutToken();

    const result = await verifyIsamsLogoutToken({
      logoutToken: token,
      jwks: { keys: [issuerPublicJwk] },
      expectedIssuer: ISSUER,
      expectedAudience: CLIENT_ID,
      clockToleranceSeconds: CLOCK_TOLERANCE_SECONDS,
    });

    expect(Result.isSuccess(result)).toBe(true);
    expect(Result.getOrThrow(result)).toEqual({
      jti: 'jti-12345',
      iat: FIXED_NOW_SECONDS,
      sid: 'sid-abc',
      sub: 'user-123',
      dedupTtlSeconds: MAX_LOGOUT_TOKEN_AGE_SECONDS + 2 * CLOCK_TOLERANCE_SECONDS,
    });
  });

  it('accepts sid-only, sub-only, and omitted typ header', async () => {
    vi.useFakeTimers({ now: FIXED_NOW });

    const sidOnly = await signLogoutToken({ sub: undefined }, { typ: undefined });
    const sidResult = await verifyIsamsLogoutToken({
      logoutToken: sidOnly,
      jwks: { keys: [issuerPublicJwk] },
      expectedIssuer: ISSUER,
      expectedAudience: CLIENT_ID,
      clockToleranceSeconds: CLOCK_TOLERANCE_SECONDS,
    });
    expect(Result.getOrThrow(sidResult)).toMatchObject({ sid: 'sid-abc', jti: 'jti-12345' });
    expect(Result.getOrThrow(sidResult).sub).toBeUndefined();

    const subOnly = await signLogoutToken({ sid: undefined }, { typ: 'JWT' });
    const subResult = await verifyIsamsLogoutToken({
      logoutToken: subOnly,
      jwks: { keys: [issuerPublicJwk] },
      expectedIssuer: ISSUER,
      expectedAudience: CLIENT_ID,
      clockToleranceSeconds: CLOCK_TOLERANCE_SECONDS,
    });
    expect(Result.getOrThrow(subResult)).toMatchObject({ sub: 'user-123', jti: 'jti-12345' });
    expect(Result.getOrThrow(subResult).sid).toBeUndefined();
  });

  it.each(['', 'not-a-jwt', 'a.b', 'a.b.c.d.e', `a.${'b'.repeat(20_000)}.c`])('rejects malformed or oversized token (%j) before verification', async (bad) => {
    const result = await verifyIsamsLogoutToken({
      logoutToken: bad,
      jwks: { keys: [issuerPublicJwk] },
      expectedIssuer: ISSUER,
      expectedAudience: CLIENT_ID,
      clockToleranceSeconds: CLOCK_TOLERANCE_SECONDS,
    });

    expect(result).toEqual(Result.fail('logout_token_malformed'));
  });

  it('rejects tokens signed by an untrusted key or unknown kid', async () => {
    vi.useFakeTimers({ now: FIXED_NOW });

    const wrongKey = await signLogoutToken({}, {}, attackerKeys.privateKey);
    const wrongKeyResult = await verifyIsamsLogoutToken({
      logoutToken: wrongKey,
      jwks: { keys: [issuerPublicJwk] },
      expectedIssuer: ISSUER,
      expectedAudience: CLIENT_ID,
      clockToleranceSeconds: CLOCK_TOLERANCE_SECONDS,
    });
    expect(Result.isFailure(wrongKeyResult)).toBe(true);

    const unknownKid = await signLogoutToken({}, { kid: 'rotated-key-2' });
    const unknownKidResult = await verifyIsamsLogoutToken({
      logoutToken: unknownKid,
      jwks: { keys: [issuerPublicJwk] },
      expectedIssuer: ISSUER,
      expectedAudience: CLIENT_ID,
      clockToleranceSeconds: CLOCK_TOLERANCE_SECONDS,
    });
    expect(unknownKidResult).toEqual(Result.fail('ERR_JWKS_NO_MATCHING_KEY'));
  });

  it('rejects non-logout typ headers such as at+jwt', async () => {
    vi.useFakeTimers({ now: FIXED_NOW });
    const token = await signLogoutToken({}, { typ: 'at+jwt' });

    const result = await verifyIsamsLogoutToken({
      logoutToken: token,
      jwks: { keys: [issuerPublicJwk] },
      expectedIssuer: ISSUER,
      expectedAudience: CLIENT_ID,
      clockToleranceSeconds: CLOCK_TOLERANCE_SECONDS,
    });

    expect(result).toEqual(Result.fail('logout_token_typ_invalid'));
  });

  it('rejects logout tokens containing a nonce claim', async () => {
    vi.useFakeTimers({ now: FIXED_NOW });
    const token = await signLogoutToken({ nonce: '' });

    const result = await verifyIsamsLogoutToken({
      logoutToken: token,
      jwks: { keys: [issuerPublicJwk] },
      expectedIssuer: ISSUER,
      expectedAudience: CLIENT_ID,
      clockToleranceSeconds: CLOCK_TOLERANCE_SECONDS,
    });

    expect(result).toEqual(Result.fail('logout_token_nonce_present'));
  });

  it('enforces iat freshness window with clock tolerance', async () => {
    vi.useFakeTimers({ now: FIXED_NOW });

    // Within skew in the future (20s <= 30s) succeeds.
    const slightlyFuture = await signLogoutToken({ iat: FIXED_NOW_SECONDS + 20 });
    expect(
      Result.isSuccess(
        await verifyIsamsLogoutToken({
          logoutToken: slightlyFuture,
          jwks: { keys: [issuerPublicJwk] },
          expectedIssuer: ISSUER,
          expectedAudience: CLIENT_ID,
          clockToleranceSeconds: CLOCK_TOLERANCE_SECONDS,
        }),
      ),
    ).toBe(true);

    // Beyond skew in the future (40s > 30s) fails.
    const tooFuture = await signLogoutToken({ iat: FIXED_NOW_SECONDS + 40 });
    expect(
      await verifyIsamsLogoutToken({
        logoutToken: tooFuture,
        jwks: { keys: [issuerPublicJwk] },
        expectedIssuer: ISSUER,
        expectedAudience: CLIENT_ID,
        clockToleranceSeconds: CLOCK_TOLERANCE_SECONDS,
      }),
    ).toEqual(Result.fail('logout_token_iat_in_future'));

    // Older than maxAge + clockTolerance (300 + 30 = 330s) fails.
    const stale = await signLogoutToken({ iat: FIXED_NOW_SECONDS - 331 });
    expect(
      await verifyIsamsLogoutToken({
        logoutToken: stale,
        jwks: { keys: [issuerPublicJwk] },
        expectedIssuer: ISSUER,
        expectedAudience: CLIENT_ID,
        clockToleranceSeconds: CLOCK_TOLERANCE_SECONDS,
      }),
    ).toEqual(Result.fail('logout_token_iat_expired'));
  });

  it.each([
    ['missing exp', { exp: undefined }, 'logout_token_exp_missing'],
    ['multi-audience aud', { aud: [CLIENT_ID, 'other-client'] }, 'logout_token_aud_invalid'],
    ['missing jti', { jti: undefined }, 'logout_token_jti_missing'],
    ['empty jti', { jti: '   ' }, 'logout_token_jti_missing'],
    ['missing events', { events: undefined }, 'logout_token_events_invalid'],
    ['wrong event URI', { events: { 'http://example.test/other': {} } }, 'logout_token_events_invalid'],
    ['null event value', { events: { [BACKCHANNEL_LOGOUT_EVENT_URI]: null } }, 'logout_token_events_invalid'],
    ['array event value', { events: { [BACKCHANNEL_LOGOUT_EVENT_URI]: [] } }, 'logout_token_events_invalid'],
    ['missing both sid and sub', { sid: undefined, sub: undefined }, 'logout_token_subject_and_sid_missing'],
    ['empty sid', { sid: '' }, 'logout_token_sid_invalid'],
    ['null sub', { sub: null }, 'logout_token_sub_invalid'],
  ])('rejects logout_token with %s', async (_label, overrides, expectedReason) => {
    vi.useFakeTimers({ now: FIXED_NOW });
    const token = await signLogoutToken(overrides);

    const result = await verifyIsamsLogoutToken({
      logoutToken: token,
      jwks: { keys: [issuerPublicJwk] },
      expectedIssuer: ISSUER,
      expectedAudience: CLIENT_ID,
      clockToleranceSeconds: CLOCK_TOLERANCE_SECONDS,
    });

    expect(result).toEqual(Result.fail(expectedReason));
  });
});
