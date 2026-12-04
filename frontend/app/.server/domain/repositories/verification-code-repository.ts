import { Redacted } from 'effect';
import { inject, injectable } from 'inversify';
import { randomUUID } from 'node:crypto';

import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import type { VerificationCodeEmailRequestEntity, VerificationCodeEmailResponseEntity } from '~/.server/domain/entities';
import type { HttpClient } from '~/.server/http/http-client';
import type { Logger } from '~/.server/logging';
import { createLogger } from '~/.server/logging';
import { Traced } from '~/.server/observability/decorator';
import { throwAppError } from '~/.server/utils/error-utils';
import { buildEndpointUrl } from '~/.server/utils/url-utils';
import { HttpStatusCodes } from '~/constants/http-status-codes';
import { ErrorCodes } from '~/errors/error-codes';

export interface VerificationCodeRepository {
  /**
   * Sends a verification code email to the specified recipient.
   *
   * @param verificationCodeEmailRequestEntity The request entity containing verification code email request details.
   * @returns A promise resolving to an `VerificationCodeEmailResponseEntity` containing the result of the operation.
   */
  sendVerificationCodeEmail(verificationCodeEmailRequestEntity: VerificationCodeEmailRequestEntity): Promise<VerificationCodeEmailResponseEntity>;

  /**
   * Retrieves metadata associated with the verification code repository.
   *
   * @returns A record where the keys and values are strings representing metadata information.
   */
  getMetadata(): Record<string, string>;

  /**
   * Performs a health check to ensure that the verification code repository is operational.
   *
   * @throws An error if the health check fails or the repository is unavailable.
   * @returns A promise that resolves when the health check completes successfully.
   */
  checkHealth(): Promise<void>;
}

@injectable()
export class DefaultVerificationCodeRepository implements VerificationCodeRepository {
  private readonly log: Logger;
  private readonly serverConfig: Pick<
    ServerConfig,
    | 'GC_NOTIFY_API_KEY'
    | 'HTTP_PROXY_URL'
    | 'INTEROP_API_BASE_URI'
    | 'INTEROP_VERIFICATION_CODE_BASE_URI'
    | 'INTEROP_VERIFICATION_CODE_NOTIFICATIONS_EMAIL_PATHNAME'
    | 'INTEROP_VERIFICATION_CODE_NOTIFICATIONS_PATHNAME'
    | 'INTEROP_API_SUBSCRIPTION_KEY'
    | 'INTEROP_VERIFICATION_CODE_SUBSCRIPTION_KEY'
  >;
  private readonly httpClient: HttpClient;
  private readonly subscriptionKey: Redacted.Redacted<string>;
  private readonly notificationsEmailUrl: string;
  private readonly notificationsUrl: string;

  constructor(
    @inject(TYPES.ServerConfig) serverConfig: Pick<
      ServerConfig,
      | 'GC_NOTIFY_API_KEY'
      | 'HTTP_PROXY_URL'
      | 'INTEROP_API_BASE_URI'
      | 'INTEROP_VERIFICATION_CODE_BASE_URI'
      | 'INTEROP_VERIFICATION_CODE_NOTIFICATIONS_EMAIL_PATHNAME'
      | 'INTEROP_VERIFICATION_CODE_NOTIFICATIONS_PATHNAME'
      | 'INTEROP_API_SUBSCRIPTION_KEY'
      | 'INTEROP_VERIFICATION_CODE_SUBSCRIPTION_KEY'
    >,
    @inject(TYPES.HttpClient) httpClient: HttpClient,
  ) {
    this.log = createLogger('DefaultVerificationCodeRepository');
    this.serverConfig = serverConfig;
    this.httpClient = httpClient;
    this.subscriptionKey = this.serverConfig.INTEROP_VERIFICATION_CODE_SUBSCRIPTION_KEY ?? this.serverConfig.INTEROP_API_SUBSCRIPTION_KEY;
    const baseUri = this.serverConfig.INTEROP_VERIFICATION_CODE_BASE_URI ?? this.serverConfig.INTEROP_API_BASE_URI;
    this.notificationsEmailUrl = buildEndpointUrl(baseUri, this.serverConfig.INTEROP_VERIFICATION_CODE_NOTIFICATIONS_EMAIL_PATHNAME);
    this.notificationsUrl = buildEndpointUrl(baseUri, this.serverConfig.INTEROP_VERIFICATION_CODE_NOTIFICATIONS_PATHNAME);
  }

  @Traced()
  async sendVerificationCodeEmail(verificationCodeEmailRequestEntity: VerificationCodeEmailRequestEntity): Promise<VerificationCodeEmailResponseEntity> {
    this.log.trace('Sending verification code email');

    const url = this.notificationsEmailUrl;
    const response = await this.httpClient.instrumentedFetch('http.client.interop-api.email-notifications.posts', url, {
      proxyUrl: this.serverConfig.HTTP_PROXY_URL,
      method: 'POST',
      headers: {
        Authorization: `ApiKey-v1 ${Redacted.value(this.serverConfig.GC_NOTIFY_API_KEY)}`,
        'Content-Type': 'application/json',
        'Ocp-Apim-Subscription-Key': Redacted.value(this.subscriptionKey),
      },
      body: JSON.stringify(verificationCodeEmailRequestEntity),
    });

    if (!response.ok) {
      await response.text();

      if (response.status === HttpStatusCodes.TOO_MANY_REQUESTS) {
        // TODO ::: GjB ::: this throw is to facilitate enabling the application kill switch -- it should be removed once the killswitch functionality is removed
        throwAppError('Failed to POST to /notifications/email. Status: 429, Status Text: Too Many Requests', ErrorCodes.API_VERIFY_CODE_EMAIL_SEND_RATE_LIMITED);
      }

      throwAppError('Verification email send failed.', ErrorCodes.API_VERIFY_CODE_EMAIL_SEND_FAILED);
    }

    const verificationCodeEmailResponseEntity = (await response.json()) as VerificationCodeEmailResponseEntity;
    this.log.trace('Verification code email response received');
    return verificationCodeEmailResponseEntity;
  }

  getMetadata(): Record<string, string> {
    return {
      notificationsEmailUrl: this.notificationsEmailUrl,
      notificationsUrl: this.notificationsUrl,
    };
  }

  @Traced()
  async checkHealth(): Promise<void> {
    this.log.trace('Checking health for verification code repository');

    const url = this.notificationsUrl;
    const response = await this.httpClient.instrumentedFetch('http.client.interop-api.email-notifications.gets', url, {
      proxyUrl: this.serverConfig.HTTP_PROXY_URL,
      method: 'GET',
      headers: {
        Authorization: `ApiKey-v1 ${Redacted.value(this.serverConfig.GC_NOTIFY_API_KEY)}`,
        'Content-Type': 'application/json',
        'Ocp-Apim-Subscription-Key': Redacted.value(this.subscriptionKey),
      },
    });

    if (!response.ok) {
      await response.text();

      if (response.status === HttpStatusCodes.TOO_MANY_REQUESTS) {
        // TODO ::: GjB ::: this throw is to facilitate enabling the application kill switch -- it should be removed once the killswitch functionality is removed
        throwAppError('Failed to GET /notifications. Status: 429, Status Text: Too Many Requests', ErrorCodes.API_VERIFY_CODE_HEALTH_RATE_LIMITED);
      }

      throwAppError('Notification health check failed.', ErrorCodes.API_VERIFY_CODE_HEALTH_FAILED);
    }
  }
}

@injectable()
export class MockVerificationCodeRepository implements VerificationCodeRepository {
  private readonly log: Logger;

  constructor() {
    this.log = createLogger('MockVerificationCodeRepository');
  }

  async sendVerificationCodeEmail(verificationCodeEmailRequestEntity: VerificationCodeEmailRequestEntity): Promise<VerificationCodeEmailResponseEntity> {
    this.log.trace('Generating mock verification code email');

    const id = randomUUID();
    const verificationCodeEmailResponseEntity: VerificationCodeEmailResponseEntity = {
      id,
      content: {
        subject: 'Email address verification',
        body: `Your verification code is: ${verificationCodeEmailRequestEntity.personalisation.EmailVerificationCode}`,
        from_email: 'test@example.com',
      },
      uri: `https://api.example.com/v1/notifications/${id}`,
      template: {
        id: verificationCodeEmailRequestEntity.template_id,
        version: 1,
        uri: `https://api.example.com/v1/templates/${verificationCodeEmailRequestEntity.template_id}`,
      },
    };

    this.log.trace('Mock verification code email response generated');
    return await Promise.resolve(verificationCodeEmailResponseEntity);
  }

  getMetadata(): Record<string, string> {
    return {
      mockEnabled: 'true',
    };
  }

  async checkHealth(): Promise<void> {
    return await Promise.resolve();
  }
}
