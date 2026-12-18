import { injectable } from 'inversify';

import type { HCaptchaErrorCode, HCaptchaVerifyRequestDto, HCaptchaVerifyResponseDto } from '~/.server/web/dtos';
import type { HCaptchaVerifyRequestEntity, HCaptchaVerifyResponseEntity } from '~/.server/web/entities';

const ALLOWED_HCAPTCHA_ERROR_CODES: ReadonlySet<string> = new Set<HCaptchaErrorCode>([
  'missing-input-secret',
  'invalid-input-secret',
  'missing-input-response',
  'invalid-input-response',
  'expired-input-response',
  'already-seen-response',
  'invalid-or-already-seen-response',
  'bad-request',
  'missing-remoteip',
  'invalid-remoteip',
  'not-using-dummy-passcode',
  'sitekey-secret-mismatch',
]);

function isAllowedHCaptchaErrorCode(value: unknown): value is HCaptchaErrorCode {
  return typeof value === 'string' && ALLOWED_HCAPTCHA_ERROR_CODES.has(value);
}

export interface HCaptchaDtoMapper {
  mapHCaptchaVerifyRequestDtoToHCaptchaVerifyRequestEntity(hCaptchaVerifyRequestDto: HCaptchaVerifyRequestDto): HCaptchaVerifyRequestEntity;
  mapHCaptchaVerifyResponseEntityToHCaptchaVerifyResponseDto(hCaptchaVerifyResponseEntity: HCaptchaVerifyResponseEntity): HCaptchaVerifyResponseDto;
}

@injectable()
export class DefaultHCaptchaDtoMapper implements HCaptchaDtoMapper {
  mapHCaptchaVerifyRequestDtoToHCaptchaVerifyRequestEntity({ hCaptchaResponse, ipAddress }: HCaptchaVerifyRequestDto): HCaptchaVerifyRequestEntity {
    return { hCaptchaResponse, ipAddress };
  }

  mapHCaptchaVerifyResponseEntityToHCaptchaVerifyResponseDto({ success, score, 'error-codes': rawErrorCodes }: HCaptchaVerifyResponseEntity): HCaptchaVerifyResponseDto {
    const errorCodes = Array.isArray(rawErrorCodes) ? [...new Set(rawErrorCodes.filter(isAllowedHCaptchaErrorCode))] : undefined;

    return {
      success,
      score,
      ...(errorCodes && errorCodes.length > 0 ? { errorCodes } : {}),
    };
  }
}
