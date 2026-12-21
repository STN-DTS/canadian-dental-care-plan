import { CompactEncrypt, SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import type { JSONWebKeySet, JWEContentEncryptionAlgorithm, JWEKeyManagementAlgorithm, JWTVerifyGetKey } from 'jose';
import { createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto';
import { inspect } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { decryptAndParseIsamsUserInfo } from '~/.server/auth/isams-userinfo';
import { hasIloa2VerifiedClaims } from '~/.server/auth/isams-userinfo-schema';
import type { Logger } from '~/.server/logging';
import { AppError } from '~/errors/app-error';
import { ErrorCodes } from '~/errors/error-codes';

const logger = vi.hoisted(() => ({ trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn() }));

vi.mock(import('~/.server/logging'), async (importOriginal) => ({
  ...(await importOriginal()),
  createLogger: () => logger as unknown as Logger,
}));

const issuer = 'https://isams.example.test/oauth2';
const audience = 'cdcp-isams-client';
const subject = 'synthetic-subject-123';

const encryptionKeyPair = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const wrongKeyPair = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const encryptionPrivateKey = createPrivateKey(encryptionKeyPair.privateKey);
const encryptionPublicKey = createPublicKey(encryptionKeyPair.publicKey);
const wrongPublicKey = createPublicKey(wrongKeyPair.publicKey);

const providerSigningKeys = await generateKeyPair('RS256');
const attackerSigningKeys = await generateKeyPair('RS256');
const providerJwk = { ...(await exportJWK(providerSigningKeys.publicKey)), kid: 'provider-sig-1', alg: 'RS256', use: 'sig' };
const providerJwks: JSONWebKeySet = { keys: [providerJwk] };

const providerKeyResolver = createLocalJWKSet(providerJwks);

async function encryptPayload(
  payload: string | Uint8Array,
  { alg = 'RSA-OAEP-256', enc = 'A256GCM', cty, publicKey = encryptionPublicKey }: { alg?: JWEKeyManagementAlgorithm; enc?: JWEContentEncryptionAlgorithm; cty?: string; publicKey?: ReturnType<typeof createPublicKey> } = {},
) {
  const bytes = typeof payload === 'string' ? new TextEncoder().encode(payload) : payload;
  const header: { alg: JWEKeyManagementAlgorithm; enc: JWEContentEncryptionAlgorithm; cty?: string } = { alg, enc };

  if (cty !== undefined) {
    header.cty = cty;
  }

  return await new CompactEncrypt(bytes).setProtectedHeader(header).encrypt(publicKey);
}

async function decrypt(jwe: string, getKey: JWTVerifyGetKey = providerKeyResolver, clockToleranceSeconds?: number) {
  return await decryptAndParseIsamsUserInfo({
    jwe,
    encryptionKey: encryptionPrivateKey,
    expectedSubject: subject,
    expectedIssuer: issuer,
    expectedAudience: audience,
    ...(clockToleranceSeconds !== undefined && { clockToleranceSeconds }),
    getKey,
  });
}

async function signNestedUserInfo(claims: Record<string, unknown>, signingKey = providerSigningKeys.privateKey, expiresAt?: number) {
  const jwt = new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: providerJwk.kid }).setIssuer(issuer).setAudience(audience).setSubject(subject).setIssuedAt();
  const innerJws = await (expiresAt === undefined ? jwt.setExpirationTime('5m') : jwt.setExpirationTime(expiresAt)).sign(signingKey);
  return await encryptPayload(innerJws, { cty: 'JWT' });
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }

  throw new Error('Expected promise to reject');
}

describe('decryptAndParseIsamsUserInfo', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it.each<[JWEKeyManagementAlgorithm, JWEContentEncryptionAlgorithm]>([
    ['RSA-OAEP', 'A256GCM'],
    ['RSA-OAEP', 'A128CBC-HS256'],
    ['RSA-OAEP-256', 'A256GCM'],
    ['RSA-OAEP-256', 'A128CBC-HS256'],
  ])('decrypts JWE (%s / %s) and separates self-asserted profile claims from verified_claims', async (alg, enc) => {
    const getKey = vi.fn(providerKeyResolver);
    const jwe = await encryptPayload(
      JSON.stringify({
        sub: subject,
        name: 'Chris Smith',
        given_name: 'Chris',
        family_name: 'Smith',
        locale: 'en-CA',
        email: 'chris@example.test',
        email_verified: true,
        verified_claims: { trust_framework: 'ca_gc_tf', assurance_level: 'ILoA2', given_name: 'Christopher', family_name: 'Smith', birthdate: '1996-12-19' },
        unmodeled_claim: 'ignored',
      }),
      { alg, enc },
    );

    const claims = await decrypt(jwe, getKey);

    expect(claims).toEqual({
      sub: subject,
      profile: { name: 'Chris Smith', givenName: 'Chris', familyName: 'Smith', locale: 'en-CA', email: 'chris@example.test', emailVerified: true },
      verifiedClaims: { trustFramework: 'ca_gc_tf', assuranceLevel: 'ILoA2', givenName: 'Christopher', familyName: 'Smith', birthdate: '1996-12-19' },
    });
    expect(hasIloa2VerifiedClaims(claims)).toBe(true);
    expect(getKey).not.toHaveBeenCalled();
  });

  it.each([undefined, null])('gracefully handles %s verified_claims when user has not completed proofing', async (verifiedClaimsValue) => {
    const payload: Record<string, unknown> = { sub: subject, given_name: 'Chris', locale: 'fr-CA', ...(verifiedClaimsValue !== undefined && { verified_claims: verifiedClaimsValue }) };

    const claims = await decrypt(await encryptPayload(JSON.stringify(payload)));

    expect(claims).toEqual({ sub: subject, profile: { givenName: 'Chris', locale: 'fr-CA' } });
    expect(hasIloa2VerifiedClaims(claims)).toBe(false);
  });

  it.each([null, 12345, { id: 'nested' }])('ignores non-string sso_correlation_id (%j) without failing UserInfo parsing', async (badCorrelationId) => {
    const claims = await decrypt(await encryptPayload(JSON.stringify({ sub: subject, given_name: 'Chris', sso_correlation_id: badCorrelationId })));

    expect(claims).toEqual({ sub: subject, profile: { givenName: 'Chris' } });
  });

  it('reports hasIloa2VerifiedClaims as false when assurance_level is not ILoA2', async () => {
    const jwe = await encryptPayload(JSON.stringify({ sub: subject, verified_claims: { trust_framework: 'ca_gc_tf', assurance_level: 'ILoA1', birthdate: '1996-12-19' } }));

    const claims = await decrypt(jwe);

    expect(claims.verifiedClaims?.assuranceLevel).toBe('ILoA1');
    expect(hasIloa2VerifiedClaims(claims)).toBe(false);
  });

  it('decrypts and verifies a nested JWS UserInfo response when cty is JWT', async () => {
    const getKey = vi.fn(providerKeyResolver);
    const jwe = await signNestedUserInfo({ given_name: 'Chris', verified_claims: { trust_framework: 'ca_gc_tf', assurance_level: 'ILoA2', birthdate: '1996-12-19' } });

    const claims = await decrypt(jwe, getKey);

    expect(getKey).toHaveBeenCalledOnce();
    expect(claims.sub).toBe(subject);
    expect(claims.profile.givenName).toBe('Chris');
    expect(hasIloa2VerifiedClaims(claims)).toBe(true);
  });

  it('honors default and custom clockToleranceSeconds on nested JWS expiration', async () => {
    vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T12:00:00Z') });
    const nowSeconds = Math.floor(Temporal.Now.instant().epochMilliseconds / 1000);

    const expiredBy20s = await signNestedUserInfo({ given_name: 'Chris' }, providerSigningKeys.privateKey, nowSeconds - 20);
    await expect(decrypt(expiredBy20s)).resolves.toMatchObject({ sub: subject, profile: { givenName: 'Chris' } });
    await expect(decrypt(expiredBy20s, undefined, 15)).rejects.toMatchObject({
      errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_USERINFO_INVALID,
      meta: { reason: 'ERR_JWT_EXPIRED' },
    });

    const expiredBy35s = await signNestedUserInfo({ given_name: 'Chris' }, providerSigningKeys.privateKey, nowSeconds - 35);
    await expect(decrypt(expiredBy35s)).rejects.toMatchObject({
      errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_USERINFO_INVALID,
      meta: { reason: 'ERR_JWT_EXPIRED' },
    });
  });

  it('rejects wrong encryption key and mismatched sub without leaking claims', async () => {
    const wrongKeyError = await rejectionOf(decrypt(await encryptPayload(JSON.stringify({ sub: subject, given_name: 'SensitiveName' }), { publicKey: wrongPublicKey })));
    expect(wrongKeyError).toBeInstanceOf(AppError);
    expect(wrongKeyError).toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_USERINFO_INVALID, httpStatusCode: 502, meta: { reason: 'ERR_JWE_DECRYPTION_FAILED' } });

    const subError = await rejectionOf(decrypt(await encryptPayload(JSON.stringify({ sub: 'different-subject', given_name: 'SensitiveName' }))));
    expect(subError).toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_USERINFO_INVALID, meta: { reason: 'userinfo_subject_mismatch' } });

    const exposed = `${inspect(wrongKeyError)} ${inspect(subError)} ${JSON.stringify(logger.debug.mock.calls)}`;
    expect(exposed).not.toContain('SensitiveName');
    expect(exposed).not.toContain('different-subject');
  });

  it.each([
    ['disallowed enc (A128GCM)', async () => await encryptPayload(JSON.stringify({ sub: subject }), { alg: 'RSA-OAEP-256', enc: 'A128GCM' }), 'ERR_JOSE_ALG_NOT_ALLOWED'],
    ['disallowed alg (RSA-OAEP-384)', async () => await encryptPayload(JSON.stringify({ sub: subject }), { alg: 'RSA-OAEP-384', enc: 'A256GCM' }), 'ERR_JOSE_ALG_NOT_ALLOWED'],
    ['empty body', async () => await Promise.resolve('   '), 'userinfo_response_empty'],
    ['malformed compact JWE', async () => await Promise.resolve('not.a.jwe'), 'ERR_JWE_INVALID'],
    ['non-JSON plaintext', async () => await encryptPayload('not-json'), 'userinfo_payload_invalid_json'],
    ['non-object JSON plaintext', async () => await encryptPayload('[]'), 'userinfo_payload_invalid_json'],
    ['invalid UTF-8 plaintext', async () => await encryptPayload(new Uint8Array([0xff, 0xfe, 0xfd])), 'userinfo_payload_invalid_utf8'],
    ['unexpected cty header', async () => await encryptPayload(JSON.stringify({ sub: subject }), { cty: 'application/xml' }), 'userinfo_unexpected_jwe_cty'],
    ['impossible verified_claims birthdate', async () => await encryptPayload(JSON.stringify({ sub: subject, verified_claims: { trust_framework: 'ca_gc_tf', assurance_level: 'ILoA2', birthdate: '2026-02-30' } })), 'userinfo_claims_invalid'],
    ['non-ISO verified_claims birthdate', async () => await encryptPayload(JSON.stringify({ sub: subject, verified_claims: { trust_framework: 'ca_gc_tf', assurance_level: 'ILoA2', birthdate: '19/12/1996' } })), 'userinfo_claims_invalid'],
    ['nested JWS signed by unknown key', async () => await signNestedUserInfo({ given_name: 'Chris' }, attackerSigningKeys.privateKey), 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED'],
  ])('rejects %s', async (_label, createJwe, expectedReason) => {
    await expect(decrypt(await createJwe())).rejects.toMatchObject({
      errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_USERINFO_INVALID,
      meta: { reason: expectedReason },
    });
  });
});
