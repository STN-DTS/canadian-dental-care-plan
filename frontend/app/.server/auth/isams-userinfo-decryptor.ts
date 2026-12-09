import { ERROR_TYPE_VALUE_OTHER } from '@opentelemetry/semantic-conventions';
import { Result } from 'effect';
import type { JSONWebKeySet, JWEContentEncryptionAlgorithm, JWEKeyManagementAlgorithm, JWSAlgorithm } from 'jose';
import { compactDecrypt, createLocalJWKSet, errors as joseErrors, jwtVerify } from 'jose';
import type { KeyObject } from 'node:crypto';

import { DEFAULT_ISAMS_CLOCK_TOLERANCE_SECONDS } from '~/.server/auth/auth-provider-config-schema';

/** Key wrap and content encryption algorithms allowed for iSAMS `/oauth2/userinfo` JWE responses (WP-02-M4b Table 4). */
const ALLOWED_USERINFO_JWE_KEY_ALGORITHMS: JWEKeyManagementAlgorithm[] = ['RSA-OAEP', 'RSA-OAEP-256'];
const ALLOWED_USERINFO_JWE_CONTENT_ALGORITHMS: JWEContentEncryptionAlgorithm[] = ['A256GCM', 'A128CBC-HS256'];

/** Asymmetric JWS algorithms allowed when a UserInfo JWE wraps a signed nested JWT (`cty: "JWT"`). */
const ALLOWED_USERINFO_JWS_ALGORITHMS: JWSAlgorithm[] = ['RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'ES256', 'ES384', 'ES512'];

const JOSE_ERROR_CODE = /^ERR_(?:JOSE|JWE|JWS|JWT|JWKS)_[A-Z0-9_]+$/;
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

export type RawIsamsUserInfoPayload = Record<string, unknown>;

export type JoseErrorCode = `ERR_${'JOSE' | 'JWE' | 'JWS' | 'JWT' | 'JWKS'}_${string}`;

export type IsamsUserInfoDecryptFailureReason = 'userinfo_response_empty' | 'userinfo_payload_invalid_utf8' | 'userinfo_payload_invalid_json' | 'userinfo_unexpected_jwe_cty' | JoseErrorCode | typeof ERROR_TYPE_VALUE_OTHER;

export interface DecryptIsamsUserInfoPayloadArgs {
  /** Compact JWE string returned by the provider's `/oauth2/userinfo` endpoint. */
  readonly jwe: string;
  /** RP encryption private key (`-enc`), separate from the signing key (`-sig`). */
  readonly encryptionKey: KeyObject;
  /** Expected `iss` when verifying a nested signed JWT (`cty: "JWT"`). */
  readonly expectedIssuer: string;
  /** Expected `aud` (`client_id`) when verifying a nested signed JWT (`cty: "JWT"`). */
  readonly expectedAudience: string;
  /** JWT clock skew tolerance in seconds when verifying a nested signed JWT (`cty: "JWT"`). Defaults to `DEFAULT_ISAMS_CLOCK_TOLERANCE_SECONDS`. */
  readonly clockToleranceSeconds?: number;
  /** Lazily resolves the issuer's JWKS if the JWE wraps a signed nested JWT (`cty: "JWT"`). */
  readonly fetchJwks: () => Promise<JSONWebKeySet>;
}

/**
 * Decrypts a compact JWE UserInfo payload using the RP's `-enc` RSA private key and decodes either JSON claims or a
 * nested signed JWT (`cty: "JWT"`). Returns a bounded failure reason on invalid JWE/JWS/payload input; errors thrown
 * by `fetchJwks` propagate unchanged.
 */
export async function decryptIsamsUserInfoPayload({
  jwe,
  encryptionKey,
  expectedIssuer,
  expectedAudience,
  clockToleranceSeconds = DEFAULT_ISAMS_CLOCK_TOLERANCE_SECONDS,
  fetchJwks,
}: DecryptIsamsUserInfoPayloadArgs): Promise<Result.Result<RawIsamsUserInfoPayload, IsamsUserInfoDecryptFailureReason>> {
  const compactJwe = jwe.trim();

  if (!compactJwe) {
    return Result.fail('userinfo_response_empty');
  }

  let decrypted: Awaited<ReturnType<typeof compactDecrypt>>;

  try {
    decrypted = await compactDecrypt(compactJwe, encryptionKey, {
      keyManagementAlgorithms: ALLOWED_USERINFO_JWE_KEY_ALGORITHMS,
      contentEncryptionAlgorithms: ALLOWED_USERINFO_JWE_CONTENT_ALGORITHMS,
    });
  } catch (error) {
    return Result.fail(joseErrorType(error));
  }

  let decodedText: string;

  try {
    decodedText = UTF8_DECODER.decode(decrypted.plaintext);
  } catch {
    return Result.fail('userinfo_payload_invalid_utf8');
  }

  const contentType = decrypted.protectedHeader.cty;

  if (contentType === undefined) {
    try {
      const parsed: unknown = JSON.parse(decodedText);
      return isJsonObject(parsed) ? Result.succeed(parsed) : Result.fail('userinfo_payload_invalid_json');
    } catch {
      return Result.fail('userinfo_payload_invalid_json');
    }
  }

  if (contentType.toUpperCase() !== 'JWT') {
    return Result.fail('userinfo_unexpected_jwe_cty');
  }

  const jwks = await fetchJwks();

  try {
    const { payload } = await jwtVerify(decodedText, createLocalJWKSet(jwks), {
      algorithms: ALLOWED_USERINFO_JWS_ALGORITHMS,
      clockTolerance: clockToleranceSeconds,
      issuer: expectedIssuer,
      audience: expectedAudience,
    });
    return Result.succeed(payload);
  } catch (error) {
    return Result.fail(joseErrorType(error));
  }
}

function isJsonObject(value: unknown): value is RawIsamsUserInfoPayload {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isJoseErrorCode(code: string): code is JoseErrorCode {
  return JOSE_ERROR_CODE.test(code);
}

function joseErrorType(error: unknown): JoseErrorCode | typeof ERROR_TYPE_VALUE_OTHER {
  if (error instanceof joseErrors.JOSEError && isJoseErrorCode(error.code)) {
    return error.code;
  }

  return ERROR_TYPE_VALUE_OTHER;
}
