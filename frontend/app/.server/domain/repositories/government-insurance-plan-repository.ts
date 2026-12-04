import { Option, Redacted } from 'effect';
import { inject, injectable } from 'inversify';

import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import type { GovernmentInsurancePlanEntity, GovernmentInsurancePlanResponseEntity } from '~/.server/domain/entities';
import type { HttpClient } from '~/.server/http/http-client';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { ATTR_CDCP_REFERENCE_COUNT } from '~/.server/logging/log-attributes';
import { Traced } from '~/.server/observability/decorator';
import governmentInsurancePlanJsonDataSource from '~/.server/resources/power-platform/government-insurance-plan.json';
import { throwAppError } from '~/.server/utils/error-utils';
import { buildEndpointUrl } from '~/.server/utils/url-utils';
import { HttpStatusCodes } from '~/constants/http-status-codes';
import { ErrorCodes } from '~/errors/error-codes';

export interface GovernmentInsurancePlanRepository {
  /**
   * Fetch all government insurance plan entities.
   * @returns All government insurance plan entities.
   */
  listAllGovernmentInsurancePlans(): Promise<ReadonlyArray<GovernmentInsurancePlanEntity>>;

  /**
   * Fetch a government insurance plan entity by its id.
   * @param id The id of the government insurance plan entity.
   * @returns The government insurance plan entity or null if not found.
   */
  findGovernmentInsurancePlanById(id: string): Promise<Option.Option<GovernmentInsurancePlanEntity>>;

  /**
   * Retrieves metadata associated with the government insurance repository.
   *
   * @returns A record where the keys and values are strings representing metadata information.
   */
  getMetadata(): Record<string, string>;

  /**
   * Performs a health check to ensure that the government insurance repository is operational.
   *
   * @throws An error if the health check fails or the repository is unavailable.
   * @returns A promise that resolves when the health check completes successfully.
   */
  checkHealth(): Promise<void>;
}

export type DefaultGovernmentInsurancePlanRepositoryServerConfig = Pick<
  ServerConfig,
  | 'HTTP_PROXY_URL'
  | 'INTEROP_API_BASE_URI'
  | 'INTEROP_GOVERNMENT_INSURANCE_PLAN_BASE_URI'
  | 'INTEROP_GOVERNMENT_INSURANCE_PLAN_PATHNAME'
  | 'INTEROP_API_SUBSCRIPTION_KEY'
  | 'INTEROP_GOVERNMENT_INSURANCE_PLAN_SUBSCRIPTION_KEY'
  | 'INTEROP_API_MAX_RETRIES'
  | 'INTEROP_API_BACKOFF_MS'
>;

@injectable()
export class DefaultGovernmentInsurancePlanRepository implements GovernmentInsurancePlanRepository {
  private readonly log: Logger;
  private readonly serverConfig: DefaultGovernmentInsurancePlanRepositoryServerConfig;
  private readonly httpClient: HttpClient;
  private readonly subscriptionKey: Redacted.Redacted<string>;
  private readonly governmentInsurancePlansUrl: string;

  constructor(@inject(TYPES.ServerConfig) serverConfig: DefaultGovernmentInsurancePlanRepositoryServerConfig, @inject(TYPES.HttpClient) httpClient: HttpClient) {
    this.log = createLogger('DefaultGovernmentInsurancePlanRepository');
    this.serverConfig = serverConfig;
    this.httpClient = httpClient;
    this.subscriptionKey = this.serverConfig.INTEROP_GOVERNMENT_INSURANCE_PLAN_SUBSCRIPTION_KEY ?? this.serverConfig.INTEROP_API_SUBSCRIPTION_KEY;
    this.governmentInsurancePlansUrl = buildEndpointUrl(this.serverConfig.INTEROP_GOVERNMENT_INSURANCE_PLAN_BASE_URI ?? this.serverConfig.INTEROP_API_BASE_URI, this.serverConfig.INTEROP_GOVERNMENT_INSURANCE_PLAN_PATHNAME);
  }

  @Traced()
  async listAllGovernmentInsurancePlans(): Promise<ReadonlyArray<GovernmentInsurancePlanEntity>> {
    this.log.trace('Fetching all government insurance plans');

    const url = new URL(this.governmentInsurancePlansUrl);
    url.searchParams.set('$select', 'esdc_governmentinsuranceplanid,esdc_nameenglish,esdc_namefrench,_esdc_provinceterritorystateid_value');
    url.searchParams.set('$filter', 'statecode eq 0');
    const response = await this.httpClient.instrumentedFetch('http.client.interop-api.government-insurance-plans.gets', url, {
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
    });

    if (!response.ok) {
      await response.text();
      throwAppError('Government insurance plan list failed.', ErrorCodes.API_REFDATA_GOVERNMENT_INSURANCE_PLAN_LIST_FAILED);
    }

    const governmentInsurancePlanResponseEntity = (await response.json()) as GovernmentInsurancePlanResponseEntity;
    const governmentInsurancePlanEntities = governmentInsurancePlanResponseEntity.value;

    this.log.trace('Government insurance plans', { [ATTR_CDCP_REFERENCE_COUNT]: governmentInsurancePlanEntities.length });
    return governmentInsurancePlanEntities;
  }

  async findGovernmentInsurancePlanById(id: string): Promise<Option.Option<GovernmentInsurancePlanEntity>> {
    this.log.debug('Fetching government insurance plan');

    const governmentInsurancePlanEntities = await this.listAllGovernmentInsurancePlans();
    const governmentInsurancePlanEntity = governmentInsurancePlanEntities.find((plan) => plan.esdc_governmentinsuranceplanid === id);

    if (!governmentInsurancePlanEntity) {
      this.log.debug('Government insurance plan not found');
      return Option.none();
    }

    this.log.trace('Returning government insurance plan');
    return Option.some(governmentInsurancePlanEntity);
  }

  getMetadata(): Record<string, string> {
    return {
      governmentInsurancePlansUrl: this.governmentInsurancePlansUrl,
    };
  }

  async checkHealth(): Promise<void> {
    await this.listAllGovernmentInsurancePlans();
  }
}

@injectable()
export class MockGovernmentInsurancePlanRepository implements GovernmentInsurancePlanRepository {
  private readonly log: Logger;

  constructor() {
    this.log = createLogger('MockGovernmentInsurancePlanRepository');
  }

  async listAllGovernmentInsurancePlans(): Promise<GovernmentInsurancePlanEntity[]> {
    this.log.debug('Fetching all government insurance plans');
    const governmentInsurancePlanEntities = governmentInsurancePlanJsonDataSource.value;

    if (governmentInsurancePlanEntities.length === 0) {
      this.log.warn('No government insurance plans found', { [ATTR_CDCP_REFERENCE_COUNT]: 0 });
      return [];
    }

    this.log.trace('Returning government insurance plans', { [ATTR_CDCP_REFERENCE_COUNT]: governmentInsurancePlanEntities.length });
    return await Promise.resolve(governmentInsurancePlanEntities);
  }

  async findGovernmentInsurancePlanById(id: string): Promise<Option.Option<GovernmentInsurancePlanEntity>> {
    this.log.debug('Fetching government insurance plan');

    const governmentInsurancePlanEntities = governmentInsurancePlanJsonDataSource.value;
    const governmentInsurancePlanEntity = governmentInsurancePlanEntities.find(({ esdc_governmentinsuranceplanid }) => esdc_governmentinsuranceplanid === id);

    if (!governmentInsurancePlanEntity) {
      this.log.info('Government insurance plan not found');
      return Option.none();
    }

    return await Promise.resolve(Option.some(governmentInsurancePlanEntity));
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
