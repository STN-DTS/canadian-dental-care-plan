import { Option, Redacted } from 'effect';
import { inject, injectable } from 'inversify';

import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import type { AppealUploadEligibilityResponseEntity } from '~/.server/domain/entities';
import type { HttpClient } from '~/.server/http/http-client';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { Traced } from '~/.server/observability/decorator';
import appealUploadEligibilityJsonDataSource from '~/.server/resources/power-platform/appeal-upload-eligibility.json';
import { throwAppError } from '~/.server/utils/error-utils';
import { buildEndpointUrl, expandPathParams } from '~/.server/utils/url-utils';
import { HttpStatusCodes } from '~/constants/http-status-codes';
import { ErrorCodes } from '~/errors/error-codes';

/**
 * A repository that determines whether a client is eligible to upload appeal documents.
 */
export interface AppealUploadEligibilityRepository {
  /**
   * Fetches the appeal upload eligibility record for a client by its client number.
   *
   * @param clientNumber The client number to look up.
   * @returns The eligibility response entity, or `None` if no matching client was found.
   */
  findAppealUploadEligibilityByClientNumber(clientNumber: string): Promise<Option.Option<AppealUploadEligibilityResponseEntity>>;

  /**
   * Retrieves metadata associated with the appeal upload eligibility repository.
   *
   * @returns A record where the keys and values are strings representing metadata information.
   */
  getMetadata(): Record<string, string>;

  /**
   * Performs a health check to ensure that the appeal upload eligibility repository is operational.
   *
   * @throws An error if the health check fails or the repository is unavailable.
   * @returns A promise that resolves when the health check completes successfully.
   */
}

type DefaultAppealUploadEligibilityRepositoryServerConfig = Pick<
  ServerConfig,
  | 'HTTP_PROXY_URL'
  | 'INTEROP_API_BASE_URI'
  | 'INTEROP_APPEAL_UPLOAD_ELIGIBILITY_BASE_URI'
  | 'INTEROP_APPEAL_UPLOAD_ELIGIBILITY_PATHNAME'
  | 'INTEROP_API_SUBSCRIPTION_KEY'
  | 'INTEROP_APPEAL_UPLOAD_ELIGIBILITY_SUBSCRIPTION_KEY'
  | 'INTEROP_API_MAX_RETRIES'
  | 'INTEROP_API_BACKOFF_MS'
>;

@injectable()
export class DefaultAppealUploadEligibilityRepository implements AppealUploadEligibilityRepository {
  private readonly log: Logger;
  private readonly serverConfig: DefaultAppealUploadEligibilityRepositoryServerConfig;
  private readonly httpClient: HttpClient;
  private readonly subscriptionKey: Redacted.Redacted<string>;
  private readonly appealUploadEligibilityUrl: string;

  /**
   * The list of application statuses that are considered as pending for appeal upload eligibility purposes.
   */
  private readonly applicationPendingStatuses: readonly { id: string; name: string }[] = [
    { id: '7851084a-c4bd-f111-a059-6045bdcce2c1', name: 'Pending Review' },
    { id: 'da499a30-71c1-f011-8544-7c1e520630db', name: 'Application Paused' },
  ];

  constructor(
    @inject(TYPES.ServerConfig) serverConfig: DefaultAppealUploadEligibilityRepositoryServerConfig, //
    @inject(TYPES.HttpClient) httpClient: HttpClient,
  ) {
    this.log = createLogger('DefaultAppealUploadEligibilityRepository');
    this.serverConfig = serverConfig;
    this.httpClient = httpClient;
    this.subscriptionKey = this.serverConfig.INTEROP_APPEAL_UPLOAD_ELIGIBILITY_SUBSCRIPTION_KEY ?? this.serverConfig.INTEROP_API_SUBSCRIPTION_KEY;
    this.appealUploadEligibilityUrl = buildEndpointUrl(this.serverConfig.INTEROP_APPEAL_UPLOAD_ELIGIBILITY_BASE_URI ?? this.serverConfig.INTEROP_API_BASE_URI, this.serverConfig.INTEROP_APPEAL_UPLOAD_ELIGIBILITY_PATHNAME);
  }

  /**
   * Builds the OData filter string for pending application statuses.
   *
   * @returns A string representing the OData filter for pending application statuses.
   */
  private buildPendingStatusFilter(): string {
    return this.applicationPendingStatuses.map(({ id }) => `_esdc_pendingstatusid_value eq '${id}'`).join(' or ');
  }

  @Traced()
  async findAppealUploadEligibilityByClientNumber(clientNumber: string): Promise<Option.Option<AppealUploadEligibilityResponseEntity>> {
    this.log.debug('Fetching appeal upload eligibility');

    const url = new URL(expandPathParams(this.appealUploadEligibilityUrl, { clientNumber: encodeURIComponent(clientNumber) }));
    url.searchParams.set('$select', 'esdc_clientid,esdc_clientnumber,esdc_applicanttype,esdc_socialinsurancenumber,statecode,statuscode,esdc_suspendedon');
    url.searchParams.set(
      '$expand',
      `esdc_esdc_dentalapplicant_Clientid_esdc_client($select=esdc_dentalapplicantid,_esdc_dentalapplicationid_value,_esdc_pendingstatusid_value;$filter=statuscode eq 775170001 and (${this.buildPendingStatusFilter()})),esdc_workitem_Clientid_esdc_client($select=esdc_workitemid,_esdc_workitemtypeid_value,statecode,statuscode;$filter=statecode eq 0)`,
    );

    const response = await this.httpClient.instrumentedFetch('http.client.interop-api.appeal-upload-eligible.get', url, {
      proxyUrl: this.serverConfig.HTTP_PROXY_URL,
      method: 'GET',
      headers: {
        'Ocp-Apim-Subscription-Key': Redacted.value(this.subscriptionKey),
      },
      retryOptions: {
        retries: this.serverConfig.INTEROP_API_MAX_RETRIES,
        backoffMs: this.serverConfig.INTEROP_API_BACKOFF_MS,
        retryConditions: {
          [HttpStatusCodes.BAD_GATEWAY]: [],
        },
      },
      expectedStatuses: [HttpStatusCodes.NOT_FOUND],
    });

    if (response.status === HttpStatusCodes.NOT_FOUND) {
      this.log.debug('No client found for appeal upload eligibility');
      return Option.none();
    }

    if (!response.ok) {
      await response.text();
      throwAppError('Appeal upload eligibility lookup failed.', ErrorCodes.API_DOC_APPEAL_UPLOAD_ELIGIBILITY_FIND_FAILED);
    }

    const appealUploadEligibilityResponseEntity = (await response.json()) as AppealUploadEligibilityResponseEntity;

    this.log.trace('Appeal upload eligibility received');
    return Option.some(appealUploadEligibilityResponseEntity);
  }

  getMetadata(): Record<string, string> {
    return {
      appealUploadEligibilityUrl: this.appealUploadEligibilityUrl,
    };
  }
}

@injectable()
export class MockAppealUploadEligibilityRepository implements AppealUploadEligibilityRepository {
  private readonly log: Logger;

  constructor() {
    this.log = createLogger('MockAppealUploadEligibilityRepository');
  }

  async findAppealUploadEligibilityByClientNumber(clientNumber: string): Promise<Option.Option<AppealUploadEligibilityResponseEntity>> {
    this.log.debug('Fetching mock appeal upload eligibility');

    const appealUploadEligibilityResponseEntity = appealUploadEligibilityJsonDataSource as AppealUploadEligibilityResponseEntity;

    if (appealUploadEligibilityResponseEntity.esdc_clientnumber !== clientNumber) {
      this.log.debug('No mock client found for appeal upload eligibility');
      return await Promise.resolve(Option.none());
    }

    return await Promise.resolve(Option.some(appealUploadEligibilityResponseEntity));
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
