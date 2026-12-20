import { Redacted } from 'effect';
import { inject, injectable } from 'inversify';

import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import type { HttpClient } from '~/.server/http/http-client';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { Traced } from '~/.server/observability/decorator';
import { throwAppError } from '~/.server/utils/error-utils';
import { HCAPTCHA_CONFIGURATION_ERROR_CODES } from '~/.server/web/dtos';
import type { HCaptchaErrorCode } from '~/.server/web/dtos';
import type { HCaptchaVerifyRequestEntity, HCaptchaVerifyResponseEntity } from '~/.server/web/entities';
import { ErrorCodes } from '~/errors/error-codes';

const HCAPTCHA_VERIFY_TIMEOUT_MS = 3_000;

function isHCaptchaVerifyResponseEntity(value: unknown): value is HCaptchaVerifyResponseEntity {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const record = value as Record<string, unknown>;

  if (typeof record.success !== 'boolean') {
    return false;
  }

  if (record.score !== undefined && (typeof record.score !== 'number' || !Number.isFinite(record.score))) {
    return false;
  }

  if (record['error-codes'] !== undefined && !Array.isArray(record['error-codes'])) {
    return false;
  }

  return true;
}

export interface HCaptchaRepository {
  /**
   * Verifies a user's hCaptcha response.
   * @see https://docs.hcaptcha.com/#verify-the-user-response-server-side
   *
   * @param hCaptchaVerifyRequestEntity The hCaptcha verify request entity that includes the hCaptcha response token and optional IP address.
   * @returns A Promise that resolves to the hCaptcha verify response entity that includes the success status and score if successful.
   */
  verifyHCaptchaResponse(hCaptchaVerifyRequestEntity: HCaptchaVerifyRequestEntity): Promise<HCaptchaVerifyResponseEntity>;

  /**
   * Retrieves metadata associated with the hCaptcha repository.
   *
   * @returns A record where the keys and values are strings representing metadata information.
   */
  getMetadata(): Record<string, string>;

  /**
   * Performs a health check to ensure that the hCaptcha repository is operational.
   *
   * @throws An error if the health check fails or the repository is unavailable.
   * @returns A promise that resolves when the health check completes successfully.
   */
  checkHealth(): Promise<void>;
}

@injectable()
export class DefaultHCaptchaRepository implements HCaptchaRepository {
  private readonly log: Logger;
  private readonly serverConfig: Pick<ServerConfig, 'HCAPTCHA_SECRET_KEY' | 'HCAPTCHA_SITE_KEY' | 'HCAPTCHA_VERIFY_URL' | 'HEALTH_PLACEHOLDER_REQUEST_VALUE' | 'HTTP_PROXY_URL'>;
  private readonly httpClient: HttpClient;
  private readonly baseUrl: string;

  constructor(@inject(TYPES.ServerConfig) serverConfig: Pick<ServerConfig, 'HCAPTCHA_SECRET_KEY' | 'HCAPTCHA_SITE_KEY' | 'HCAPTCHA_VERIFY_URL' | 'HEALTH_PLACEHOLDER_REQUEST_VALUE' | 'HTTP_PROXY_URL'>, @inject(TYPES.HttpClient) httpClient: HttpClient) {
    this.log = createLogger('DefaultHCaptchaRepository');
    this.serverConfig = serverConfig;
    this.httpClient = httpClient;
    this.baseUrl = this.serverConfig.HCAPTCHA_VERIFY_URL;
  }

  @Traced()
  async verifyHCaptchaResponse({ hCaptchaResponse, ipAddress }: HCaptchaVerifyRequestEntity): Promise<HCaptchaVerifyResponseEntity> {
    this.log.trace('Verifying hCaptcha response');

    const body = new URLSearchParams({
      sitekey: this.serverConfig.HCAPTCHA_SITE_KEY,
      response: hCaptchaResponse,
      secret: Redacted.value(this.serverConfig.HCAPTCHA_SECRET_KEY),
    });

    if (ipAddress) {
      body.set('remoteip', ipAddress);
    }

    const response = await this.httpClient.instrumentedFetch('http.client.hcaptcha.posts', this.baseUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
      proxyUrl: this.serverConfig.HTTP_PROXY_URL,
      signal: AbortSignal.timeout(HCAPTCHA_VERIFY_TIMEOUT_MS),
      retryOptions: {
        // hCaptcha tokens are single-use; replaying after a lost response can return already-seen-response.
        retryOnTransportError: false,
      },
    });

    if (!response.ok) {
      throwAppError('hCaptcha verification call failed.', ErrorCodes.API_CAPTCHA_VERIFY_FAILED);
    }

    const rawPayload: unknown = await response.json();

    if (!isHCaptchaVerifyResponseEntity(rawPayload)) {
      throwAppError('hCaptcha verification response was malformed.', ErrorCodes.API_CAPTCHA_VERIFY_FAILED);
    }

    const hCaptchaVerifyResponseEntity = rawPayload;

    if (hCaptchaVerifyResponseEntity.success) {
      this.log.trace('hCaptcha verification successful');
    } else {
      this.log.trace('hCaptcha verification unsuccessful');
    }

    return hCaptchaVerifyResponseEntity;
  }

  getMetadata(): Record<string, string> {
    return {
      baseUrl: this.baseUrl,
    };
  }

  async checkHealth(): Promise<void> {
    const result = await this.verifyHCaptchaResponse({ hCaptchaResponse: this.serverConfig.HEALTH_PLACEHOLDER_REQUEST_VALUE });

    if (!result.success && result['error-codes']?.some((code) => HCAPTCHA_CONFIGURATION_ERROR_CODES.has(code as HCaptchaErrorCode))) {
      throwAppError('hCaptcha health check failed due to server configuration error.', ErrorCodes.API_CAPTCHA_VERIFY_FAILED);
    }
  }
}
