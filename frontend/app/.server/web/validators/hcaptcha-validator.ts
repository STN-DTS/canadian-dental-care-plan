import { ATTR_ERROR_TYPE } from '@opentelemetry/semantic-conventions';
import { inject, injectable } from 'inversify';

import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { ATTR_CDCP_HCAPTCHA_ERROR_CODES, ATTR_CDCP_HCAPTCHA_MAX_SCORE, ATTR_CDCP_HCAPTCHA_SCORE } from '~/.server/logging/log-attributes';
import { userLogAttributes } from '~/.server/logging/user-log-attributes';
import { Traced } from '~/.server/observability/decorator';
import type { HCaptchaErrorCode, HCaptchaVerifyRequestDto } from '~/.server/web/dtos';
import type { HCaptchaService } from '~/.server/web/services';

/**
 * hCaptcha siteverify error codes caused by server-side configuration rather than client token tampering.
 * These fail open so a secret or sitekey misconfiguration cannot silently lock out all users.
 */
const HCAPTCHA_CONFIGURATION_ERROR_CODES: ReadonlySet<HCaptchaErrorCode> = new Set(['missing-input-secret', 'invalid-input-secret', 'bad-request', 'missing-remoteip', 'not-using-dummy-passcode', 'sitekey-secret-mismatch']);

/**
 * Parameters for hCaptcha validation.
 */
export interface ValidateHCaptchaResponseParams {
  /**
   * The hCaptcha response token provided by the client.
   */
  hCaptchaResponse: string;

  /**
   * The client's IP address (optional).
   */
  ipAddress?: string;
}

/**
 * Result of hCaptcha validation.
 */
export type ValidateHCaptchaResponseResult = { isValid: true } | { isValid: false; errorMessage: string };

/**
 * Interface for validating hCaptcha responses.
 */
export interface HCaptchaValidator {
  /**
   * Validates the hCaptcha response.
   *
   * @param params - The validation parameters including the hCaptcha response, user ID, and IP address.
   * @returns The result of the validation.
   */
  validateHCaptchaResponse(params: ValidateHCaptchaResponseParams): Promise<ValidateHCaptchaResponseResult>;
}

@injectable()
export class DefaultHCaptchaValidator implements HCaptchaValidator {
  private readonly log: Logger;
  private readonly serverConfig: Pick<ServerConfig, 'HCAPTCHA_MAX_SCORE'>;
  private readonly hCaptchaService: HCaptchaService;

  constructor(@inject(TYPES.ServerConfig) serverConfig: Pick<ServerConfig, 'HCAPTCHA_MAX_SCORE'>, @inject(TYPES.HCaptchaService) hCaptchaService: HCaptchaService) {
    this.log = createLogger('DefaultHCaptchaValidator');
    this.serverConfig = serverConfig;
    this.hCaptchaService = hCaptchaService;
  }

  @Traced()
  async validateHCaptchaResponse({ hCaptchaResponse, ipAddress }: ValidateHCaptchaResponseParams): Promise<ValidateHCaptchaResponseResult> {
    this.log.debug('Starting hCaptcha response validation', userLogAttributes());

    if (!hCaptchaResponse) {
      this.log.warn('hCaptcha response not found; gracefully passing validation', userLogAttributes());
      return { isValid: true };
    }

    try {
      const hCaptchaVerifyRequestDto: HCaptchaVerifyRequestDto = { hCaptchaResponse, ipAddress };
      const { success, score, errorCodes } = await this.hCaptchaService.verifyHCaptchaResponse(hCaptchaVerifyRequestDto);

      if (!success) {
        const hasConfigurationError = errorCodes?.some((code) => HCAPTCHA_CONFIGURATION_ERROR_CODES.has(code)) ?? false;
        const errorCodeAttributes = errorCodes && errorCodes.length > 0 ? { [ATTR_CDCP_HCAPTCHA_ERROR_CODES]: [...errorCodes] } : {};

        if (hasConfigurationError) {
          this.log.error('hCaptcha verification failed due to server configuration error; gracefully passing validation', {
            ...userLogAttributes(),
            ...errorCodeAttributes,
            [ATTR_ERROR_TYPE]: 'hcaptcha_configuration_error',
          });
          return { isValid: true };
        }

        this.log.warn('hCaptcha verification unsuccessful', {
          ...userLogAttributes(),
          ...errorCodeAttributes,
          [ATTR_ERROR_TYPE]: 'hcaptcha_verification_failed',
        });
        return {
          isValid: false,
          errorMessage: 'hCaptcha response validation failed; hCaptcha verification was unsuccessful.',
        };
      }

      this.log.trace('hCaptcha verification score received', {
        ...userLogAttributes(),
        [ATTR_CDCP_HCAPTCHA_SCORE]: score,
        [ATTR_CDCP_HCAPTCHA_MAX_SCORE]: this.serverConfig.HCAPTCHA_MAX_SCORE,
      });

      if (score !== undefined && score > this.serverConfig.HCAPTCHA_MAX_SCORE) {
        this.log.warn('hCaptcha score exceeds max threshold', {
          ...userLogAttributes(),
          [ATTR_CDCP_HCAPTCHA_SCORE]: score,
          [ATTR_CDCP_HCAPTCHA_MAX_SCORE]: this.serverConfig.HCAPTCHA_MAX_SCORE,
          [ATTR_ERROR_TYPE]: 'hcaptcha_score_exceeded',
        });
        return {
          isValid: false,
          errorMessage: 'hCaptcha response validation failed; hCaptcha score exceeds threshold.',
        };
      }

      this.log.debug('hCaptcha response validated successfully', userLogAttributes());
      return { isValid: true };
    } catch {
      this.log.warn('Error during hCaptcha response validation; gracefully passing validation', {
        ...userLogAttributes(),
        [ATTR_ERROR_TYPE]: 'hcaptcha_validation_failed',
      });
      // Gracefully pass the validation if there's an issue with the external service
      return { isValid: true };
    }
  }
}
