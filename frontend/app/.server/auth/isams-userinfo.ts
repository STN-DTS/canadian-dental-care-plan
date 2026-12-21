import type { JWEContentEncryptionAlgorithm, JWEKeyManagementAlgorithm, JWSAlgorithm, JWTVerifyGetKey } from 'jose';
import { compactDecrypt, jwtVerify } from 'jose';
import type { KeyObject } from 'node:crypto';

import { DEFAULT_ISAMS_CLOCK_TOLERANCE_SECONDS } from '~/.server/auth/auth-provider-config-schema';
import type { IsamsUserInfoClaims } from '~/.server/auth/isams-userinfo-schema';
import { isamsUserInfoPayloadSchema } from '~/.server/auth/isams-userinfo-schema';
import { joseErrorType, oidcUserInfoInvalidError } from '~/.server/auth/oidc-client-errors';
import { createLogger } from '~/.server/logging';
import { isAppError } from '~/errors/app-error';

const log = createLogger('isams-userinfo');

/** Key wrap and content encryption algorithms allowed for iSAMS `/oauth2/userinfo` JWE responses (WP-02-M4b Table 4). */
const ALLOWED_USERINFO_JWE_KEY_ALGORITHMS: JWEKeyManagementAlgorithm[] = ['RSA-OAEP', 'RSA-OAEP-256'];
const ALLOWED_USERINFO_JWE_CONTENT_ALGORITHMS: JWEContentEncryptionAlgorithm[] = ['A256GCM', 'A128CBC-HS256'];

/** Asymmetric JWS algorithms allowed when a UserInfo JWE wraps a signed nested JWT (`cty: "JWT"`). */
const ALLOWED_USERINFO_JWS_ALGORITHMS: JWSAlgorithm[] = ['RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'ES256', 'ES384', 'ES512'];

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

export interface DecryptIsamsUserInfoArgs {
  /** Compact JWE string returned by the provider's `/oauth2/userinfo` endpoint. */
  readonly jwe: string;
  /** RP encryption private key (`-enc`), separate from the signing key (`-sig`). */
  readonly encryptionKey: KeyObject;
  /** Expected `sub` from the validated ID token; must exactly match UserInfo `sub` (OIDC Core 5.3.2 / 5.3.4). */
  readonly expectedSubject: string;
  /** Expected `iss` when verifying a nested signed JWT (`cty: "JWT"`). */
  readonly expectedIssuer: string;
  /** Expected `aud` (`client_id`) when verifying a nested signed JWT (`cty: "JWT"`). */
  readonly expectedAudience: string;
  /** JWT clock skew tolerance in seconds when verifying a nested signed JWT (`cty: "JWT"`). Defaults to `DEFAULT_ISAMS_CLOCK_TOLERANCE_SECONDS`. */
  readonly clockToleranceSeconds?: number;
  /** Lazily resolves the issuer's verification key when the JWE wraps a signed nested JWT (`cty: "JWT"`). */
  readonly getKey: JWTVerifyGetKey;
}

/**
 * Decrypts a compact JWE UserInfo response using the RP's `-enc` RSA private key, verifies an inner JWS if
 * `cty: "JWT"` is present, enforces `sub` matching against the ID token, and separates self-asserted `profile`
 * claims from identity-proofed `verified_claims`. `AppError` instances thrown by `getKey` propagate unchanged.
 */
export async function decryptAndParseIsamsUserInfo({ jwe, encryptionKey, expectedSubject, expectedIssuer, expectedAudience, clockToleranceSeconds = DEFAULT_ISAMS_CLOCK_TOLERANCE_SECONDS, getKey }: DecryptIsamsUserInfoArgs): Promise<IsamsUserInfoClaims> {
  const compactJwe = jwe.trim();

  if (!compactJwe) {
    throw oidcUserInfoInvalidError(log, 'userinfo_response_empty');
  }

  const decrypted = await decryptJwe({ compactJwe, encryptionKey });
  const decodedText = decodeUtf8(decrypted.plaintext);
  const rawPayload = await decodeInnerPayload({
    contentType: decrypted.protectedHeader.cty,
    decodedText,
    expectedIssuer,
    expectedAudience,
    clockToleranceSeconds,
    getKey,
  });

  const parsed = isamsUserInfoPayloadSchema.safeParse(rawPayload);

  if (!parsed.success) {
    throw oidcUserInfoInvalidError(log, 'userinfo_claims_invalid');
  }

  if (parsed.data.sub !== expectedSubject) {
    throw oidcUserInfoInvalidError(log, 'userinfo_subject_mismatch');
  }

  return parsed.data;
}

/** Decrypts a compact JWE string with the RP's `-enc` private key under the allowed key/content algorithms. */
async function decryptJwe({ compactJwe, encryptionKey }: { readonly compactJwe: string; readonly encryptionKey: KeyObject }) {
  try {
    return await compactDecrypt(compactJwe, encryptionKey, {
      keyManagementAlgorithms: ALLOWED_USERINFO_JWE_KEY_ALGORITHMS,
      contentEncryptionAlgorithms: ALLOWED_USERINFO_JWE_CONTENT_ALGORITHMS,
    });
  } catch (error) {
    throw oidcUserInfoInvalidError(log, joseErrorType(error));
  }
}

/** Decodes JWE plaintext bytes as strict UTF-8, rejecting malformed byte sequences. */
function decodeUtf8(plaintext: Uint8Array): string {
  try {
    return UTF8_DECODER.decode(plaintext);
  } catch {
    throw oidcUserInfoInvalidError(log, 'userinfo_payload_invalid_utf8');
  }
}

/**
 * Decodes the decrypted UserInfo plaintext according to the JWE `cty` header:
 * - Absent `cty`: parses raw JSON claims object.
 * - `cty: "JWT"`: verifies a nested signed JWT against `getKey` (`iss`, `aud`, and clock tolerance).
 * - Any other `cty`: rejects as unexpected.
 */
async function decodeInnerPayload({
  contentType,
  decodedText,
  expectedIssuer,
  expectedAudience,
  clockToleranceSeconds,
  getKey,
}: {
  readonly contentType: string | undefined;
  readonly decodedText: string;
  readonly expectedIssuer: string;
  readonly expectedAudience: string;
  readonly clockToleranceSeconds: number;
  readonly getKey: JWTVerifyGetKey;
}): Promise<Record<string, unknown>> {
  if (contentType === undefined) {
    try {
      const parsed: unknown = JSON.parse(decodedText);

      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Handled below with bounded error reason.
    }

    throw oidcUserInfoInvalidError(log, 'userinfo_payload_invalid_json');
  }

  if (contentType.toUpperCase() !== 'JWT') {
    throw oidcUserInfoInvalidError(log, 'userinfo_unexpected_jwe_cty');
  }

  try {
    const { payload } = await jwtVerify(decodedText, getKey, {
      algorithms: ALLOWED_USERINFO_JWS_ALGORITHMS,
      clockTolerance: clockToleranceSeconds,
      currentDate: new Date(Temporal.Now.instant().epochMilliseconds),
      issuer: expectedIssuer,
      audience: expectedAudience,
    });
    return payload;
  } catch (error) {
    if (isAppError(error)) {
      throw error;
    }

    throw oidcUserInfoInvalidError(log, joseErrorType(error));
  }
}
