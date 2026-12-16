import { Redacted } from 'effect';
import { inject, injectable } from 'inversify';

import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import type { ApplicationStatusBasicInfoRequestEntity, ApplicationStatusEntity, ApplicationStatusSinRequestEntity } from '~/.server/domain/entities';
import type { HttpClient } from '~/.server/http/http-client';
import type { Logger } from '~/.server/logging';
import { createLogger } from '~/.server/logging';
import { Traced } from '~/.server/observability/decorator';
import clientFriendlyStatusDataSource from '~/.server/resources/power-platform/client-friendly-status.json';
import { throwAppError } from '~/.server/utils/error-utils';
import { buildEndpointUrl } from '~/.server/utils/url-utils';
import { HttpStatusCodes } from '~/constants/http-status-codes';
import { ErrorCodes } from '~/errors/error-codes';
import { expectDefined } from '~/utils/assert-utils';

/**
 * A repository that provides access to application status data.
 */
export interface ApplicationStatusRepository {
  /**
   * Gets the application status of an applicant by basic info.
   *
   * @param applicationStatusBasicInfoRequestEntity The basic info request entity.
   * @returns A Promise that resolves to the application status entity.
   */
  getApplicationStatusByBasicInfo(applicationStatusBasicInfoRequestEntity: ApplicationStatusBasicInfoRequestEntity): Promise<ApplicationStatusEntity>;

  /**
   * Gets the application status of an applicant by SIN.
   *
   * @param applicationStatusSinRequestEntity The SIN request entity.
   * @returns A Promise that resolves to the application status entity.
   */
  getApplicationStatusBySin(applicationStatusSinRequestEntity: ApplicationStatusSinRequestEntity): Promise<ApplicationStatusEntity>;

  /**
   * Retrieves metadata associated with the application status repository.
   *
   * @returns A record where the keys and values are strings representing metadata information.
   */
  getMetadata(): Record<string, string>;

  /**
   * Performs a health check to ensure that the application status repository is operational.
   *
   * @throws An error if the health check fails or the repository is unavailable.
   * @returns A promise that resolves when the health check completes successfully.
   */
  checkHealth(): Promise<void>;
}

@injectable()
export class DefaultApplicationStatusRepository implements ApplicationStatusRepository {
  private readonly log: Logger;
  private readonly serverConfig: Pick<
    ServerConfig,
    | 'HEALTH_PLACEHOLDER_REQUEST_VALUE'
    | 'HTTP_PROXY_URL'
    | 'INTEROP_API_BASE_URI'
    | 'INTEROP_STATUS_CHECK_STATUS_PATHNAME'
    | 'INTEROP_STATUS_CHECK_STATUS_FNLNDOB_PATHNAME'
    | 'INTEROP_API_SUBSCRIPTION_KEY'
    | 'INTEROP_STATUS_CHECK_BASE_URI'
    | 'INTEROP_STATUS_CHECK_SUBSCRIPTION_KEY'
    | 'INTEROP_API_MAX_RETRIES'
    | 'INTEROP_API_BACKOFF_MS'
  >;
  private readonly httpClient: HttpClient;
  private readonly subscriptionKey: Redacted.Redacted<string>;
  private readonly statusUrl: string;
  private readonly statusFnlndobUrl: string;

  constructor(
    @inject(TYPES.ServerConfig)
    serverConfig: Pick<
      ServerConfig,
      | 'HEALTH_PLACEHOLDER_REQUEST_VALUE'
      | 'HTTP_PROXY_URL'
      | 'INTEROP_API_BASE_URI'
      | 'INTEROP_STATUS_CHECK_STATUS_PATHNAME'
      | 'INTEROP_STATUS_CHECK_STATUS_FNLNDOB_PATHNAME'
      | 'INTEROP_API_SUBSCRIPTION_KEY'
      | 'INTEROP_STATUS_CHECK_BASE_URI'
      | 'INTEROP_STATUS_CHECK_SUBSCRIPTION_KEY'
      | 'INTEROP_API_MAX_RETRIES'
      | 'INTEROP_API_BACKOFF_MS'
    >,
    @inject(TYPES.HttpClient) httpClient: HttpClient,
  ) {
    this.log = createLogger('DefaultApplicationStatusRepository');
    this.serverConfig = serverConfig;
    this.httpClient = httpClient;
    this.subscriptionKey = this.serverConfig.INTEROP_STATUS_CHECK_SUBSCRIPTION_KEY ?? this.serverConfig.INTEROP_API_SUBSCRIPTION_KEY;
    const baseUri = this.serverConfig.INTEROP_STATUS_CHECK_BASE_URI ?? this.serverConfig.INTEROP_API_BASE_URI;
    this.statusUrl = buildEndpointUrl(baseUri, this.serverConfig.INTEROP_STATUS_CHECK_STATUS_PATHNAME);
    this.statusFnlndobUrl = buildEndpointUrl(baseUri, this.serverConfig.INTEROP_STATUS_CHECK_STATUS_FNLNDOB_PATHNAME);
  }

  @Traced()
  async getApplicationStatusByBasicInfo(applicationStatusBasicInfoRequestEntity: ApplicationStatusBasicInfoRequestEntity): Promise<ApplicationStatusEntity> {
    this.log.trace('Fetching application status by basic info');

    const url = this.statusFnlndobUrl;
    const response = await this.httpClient.instrumentedFetch('http.client.interop-api.status-fnlndob.posts', url, {
      proxyUrl: this.serverConfig.HTTP_PROXY_URL,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Ocp-Apim-Subscription-Key': Redacted.value(this.subscriptionKey),
      },
      body: JSON.stringify(applicationStatusBasicInfoRequestEntity),
      retryOptions: {
        retries: this.serverConfig.INTEROP_API_MAX_RETRIES,
        backoffMs: this.serverConfig.INTEROP_API_BACKOFF_MS,
        retryConditions: {
          [HttpStatusCodes.BAD_GATEWAY]: [],
        },
      },
    });

    if (!response.ok) {
      await response.text();

      if (response.status === HttpStatusCodes.TOO_MANY_REQUESTS) {
        // TODO ::: GjB ::: this throw is to facilitate enabling the application kill switch -- it should be removed once the killswitch functionality is removed
        throwAppError('Failed to POST to /status_fnlndob. Status: 429, Status Text: Too Many Requests', ErrorCodes.API_STATUS_FIND_BY_BASIC_INFO_RATE_LIMITED);
      }

      throwAppError('Basic-info status lookup failed.', ErrorCodes.API_STATUS_FIND_BY_BASIC_INFO_FAILED);
    }

    const applicationStatusEntity = (await response.json()) as ApplicationStatusEntity;
    this.log.trace('Returning application status');
    return applicationStatusEntity;
  }

  @Traced()
  async getApplicationStatusBySin(applicationStatusSinRequestEntity: ApplicationStatusSinRequestEntity): Promise<ApplicationStatusEntity> {
    this.log.trace('Fetching application status by SIN');

    const url = this.statusUrl;
    const response = await this.httpClient.instrumentedFetch('http.client.interop-api.status.posts', url, {
      proxyUrl: this.serverConfig.HTTP_PROXY_URL,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Ocp-Apim-Subscription-Key': Redacted.value(this.subscriptionKey),
      },
      body: JSON.stringify(applicationStatusSinRequestEntity),
      retryOptions: {
        retries: this.serverConfig.INTEROP_API_MAX_RETRIES,
        backoffMs: this.serverConfig.INTEROP_API_BACKOFF_MS,
        retryConditions: {
          [HttpStatusCodes.BAD_GATEWAY]: [],
        },
      },
    });

    if (!response.ok) {
      await response.text();

      if (response.status === HttpStatusCodes.TOO_MANY_REQUESTS) {
        // TODO ::: GjB ::: this throw is to facilitate enabling the application kill switch -- it should be removed once the killswitch functionality is removed
        throwAppError('Failed to POST to /status. Status: 429, Status Text: Too Many Requests', ErrorCodes.API_STATUS_FIND_BY_SIN_RATE_LIMITED);
      }

      throwAppError('SIN status lookup failed.', ErrorCodes.API_STATUS_FIND_BY_SIN_FAILED);
    }

    const applicationStatusEntity = (await response.json()) as ApplicationStatusEntity;
    this.log.trace('Returning application status');
    return applicationStatusEntity;
  }

  getMetadata(): Record<string, string> {
    return {
      statusUrl: this.statusUrl,
      statusFnlndobUrl: this.statusFnlndobUrl,
    };
  }

  async checkHealth(): Promise<void> {
    await this.getApplicationStatusBySin({
      BenefitApplication: {
        Applicant: {
          ClientIdentification: [
            {
              IdentificationID: this.serverConfig.HEALTH_PLACEHOLDER_REQUEST_VALUE,
            },
          ],
          PersonSINIdentification: {
            IdentificationID: this.serverConfig.HEALTH_PLACEHOLDER_REQUEST_VALUE,
          },
        },
      },
    });
  }
}

/**
 * Application code that makes the mock fail like the interop API answering 429, so tests can exercise the
 * real AppError path (correlation ID on the error page, full error in the server logs).
 */
export const MOCK_TOO_MANY_REQUESTS_APPLICATION_CODE = '999429';

@injectable()
export class MockApplicationStatusRepository implements ApplicationStatusRepository {
  /**
   * Mock mapping for application codes to application status codes
   * which can then be used to render on the frontend
   *
   * Example mapping:
   *  {
   *    '000001': '873ac4c6-77c0-ee11-9079-000d3a09d132',
   *    '000002': 'f752c665-c4e6-ee11-a204-000d3a09d1b8',
   *    '000003': 'e882086c-c4e6-ee11-a204-000d3a09d1b8',
   *  }
   */
  private readonly MOCK_APPLICATION_CODES_TO_STATUS_CODES_MAP: Record<string, string> = Object.fromEntries(
    clientFriendlyStatusDataSource.value.map(({ esdc_clientfriendlystatusid }, i) => {
      return [(i + 1).toString().padStart(6, '0'), esdc_clientfriendlystatusid];
    }),
  );

  private readonly log: Logger;

  constructor() {
    this.log = createLogger('MockApplicationStatusRepository');
  }

  async getApplicationStatusByBasicInfo(applicationStatusBasicInfoRequestEntity: ApplicationStatusBasicInfoRequestEntity): Promise<ApplicationStatusEntity> {
    this.log.debug('Fetching mock application status by basic info');

    const applicationCode = expectDefined(applicationStatusBasicInfoRequestEntity.BenefitApplication.Applicant.ClientIdentification[0]?.IdentificationID, 'Expected applicationCode to be defined');

    if (applicationCode === MOCK_TOO_MANY_REQUESTS_APPLICATION_CODE) {
      throwAppError('Failed to POST to /status_fnlndob. Status: 429, Status Text: Too Many Requests', ErrorCodes.API_STATUS_FIND_BY_BASIC_INFO_RATE_LIMITED);
    }

    const statusCode = this.MOCK_APPLICATION_CODES_TO_STATUS_CODES_MAP[applicationCode];

    const applicationStatusEntity: ApplicationStatusEntity = {
      BenefitApplication: {
        BenefitApplicationStatus: [
          {
            ReferenceDataID: statusCode ?? 'c23252fe-604e-ee11-be6f-000d3a09d640',
            ReferenceDataName: 'Dental Status Code',
          },
        ],
      },
    };

    this.log.debug('Returning mock application status');
    return await Promise.resolve(applicationStatusEntity);
  }

  async getApplicationStatusBySin(applicationStatusSinRequestEntity: ApplicationStatusSinRequestEntity): Promise<ApplicationStatusEntity> {
    this.log.debug('Fetching mock application status by SIN');

    const applicationCode = expectDefined(applicationStatusSinRequestEntity.BenefitApplication.Applicant.ClientIdentification[0]?.IdentificationID, 'Expected applicationCode to be defined');

    if (applicationCode === MOCK_TOO_MANY_REQUESTS_APPLICATION_CODE) {
      throwAppError('Failed to POST to /status. Status: 429, Status Text: Too Many Requests', ErrorCodes.API_STATUS_FIND_BY_SIN_RATE_LIMITED);
    }

    const statusCode = this.MOCK_APPLICATION_CODES_TO_STATUS_CODES_MAP[applicationCode];

    const applicationStatusEntity: ApplicationStatusEntity = {
      BenefitApplication: {
        BenefitApplicationStatus: [
          {
            ReferenceDataID: statusCode ?? 'c23252fe-604e-ee11-be6f-000d3a09d640',
            ReferenceDataName: 'Dental Status Code',
          },
        ],
      },
    };

    this.log.debug('Returning mock application status');
    return await Promise.resolve(applicationStatusEntity);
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
