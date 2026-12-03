import { ATTR_ERROR_TYPE } from '@opentelemetry/semantic-conventions';
import { Result } from 'effect';

import type { DecryptOpenIdUserInfoPayloadArgs } from '~/.server/auth/openid-userinfo-decryptor';
import { decryptOpenIdUserInfoPayload } from '~/.server/auth/openid-userinfo-decryptor';
import type { OpenIdUserInfoClaims } from '~/.server/auth/openid-userinfo-schema';
import { openIdUserInfoPayloadSchema } from '~/.server/auth/openid-userinfo-schema';
import { createLogger } from '~/.server/logging';
import { createAppError } from '~/.server/utils/error-utils';
import { HttpStatusCodes } from '~/constants/http-status-codes';
import type { AppError } from '~/errors/app-error';
import { ErrorCodes } from '~/errors/error-codes';

const log = createLogger('openid-userinfo');

export interface DecryptOpenIdUserInfoArgs extends DecryptOpenIdUserInfoPayloadArgs {
  /** Expected `sub` from the validated ID token; must exactly match UserInfo `sub` (OIDC Core 5.3.2 / 5.3.4). */
  readonly expectedSubject: string;
}

/**
 * Decrypts a compact JWE UserInfo response using the RP's `-enc` RSA private key, verifies an inner JWS if
 * `cty: "JWT"` is present, enforces `sub` matching against the ID token, and separates self-asserted `profile`
 * claims from identity-proofed `verified_claims`.
 */
export async function decryptAndParseOpenIdUserInfo({ expectedSubject, ...decryptArgs }: DecryptOpenIdUserInfoArgs): Promise<OpenIdUserInfoClaims> {
  const decrypted = await decryptOpenIdUserInfoPayload(decryptArgs);

  if (Result.isFailure(decrypted)) {
    throw userInfoInvalidError(decrypted.failure);
  }

  const parsed = openIdUserInfoPayloadSchema.safeParse(decrypted.success);

  if (!parsed.success) {
    throw userInfoInvalidError('userinfo_claims_invalid');
  }

  if (parsed.data.sub !== expectedSubject) {
    throw userInfoInvalidError('userinfo_subject_mismatch');
  }

  return parsed.data;
}

function userInfoInvalidError(reason: string): AppError {
  log.debug('OIDC UserInfo validation failed', { [ATTR_ERROR_TYPE]: reason });
  return createAppError('OIDC UserInfo response is invalid.', ErrorCodes.AUTH_OIDC_CONNECTIVITY_USERINFO_INVALID, {
    httpStatusCode: HttpStatusCodes.BAD_GATEWAY,
    meta: { reason },
  });
}
