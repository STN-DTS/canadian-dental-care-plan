import { Option, Redacted } from 'effect';
import { inject, injectable } from 'inversify';

import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import type { CountriesWithProvinceTerritoryStates, ProvinceTerritoryStateEntity } from '~/.server/domain/entities';
import type { HttpClient } from '~/.server/http/http-client';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { ATTR_CDCP_REFERENCE_COUNT } from '~/.server/logging/log-attributes';
import { Traced } from '~/.server/observability/decorator';
import provinceTerritoryStateJsonDataSource from '~/.server/resources/power-platform/province-territory-state.json';
import { throwAppError } from '~/.server/utils/error-utils';
import { buildEndpointUrl } from '~/.server/utils/url-utils';
import { HttpStatusCodes } from '~/constants/http-status-codes';
import { ErrorCodes } from '~/errors/error-codes';

export interface ProvinceTerritoryStateRepository {
  /**
   * Fetch all province territory state entities.
   * @returns All province territory state entities.
   */
  listAllProvinceTerritoryStates(): Promise<ProvinceTerritoryStateEntity[]>;

  /**
   * Fetch a province territory state entity by its id.
   * @param id The id of the province territory state entity.
   * @returns The province territory state entity or null if not found.
   */
  findProvinceTerritoryStateById(id: string): Promise<Option.Option<ProvinceTerritoryStateEntity>>;

  /**
   * Fetch a province territory state entity by its id.
   * @param id The id of the province territory state entity.
   * @returns The province territory state entity or null if not found.
   */
  findProvinceTerritoryStateByCode(code: string): Promise<Option.Option<ProvinceTerritoryStateEntity>>;

  /**
   * Retrieves metadata associated with the province territory state repository.
   *
   * @returns A record where the keys and values are strings representing metadata information.
   */
  getMetadata(): Record<string, string>;

  /**
   * Performs a health check to ensure that the province territory state repository is operational.
   *
   * @throws An error if the health check fails or the repository is unavailable.
   * @returns A promise that resolves when the health check completes successfully.
   */
  checkHealth(): Promise<void>;
}

export type DefaultProvinceTerritoryStateRepositoryServerConfig = Pick<
  ServerConfig,
  | 'HTTP_PROXY_URL'
  | 'INTEROP_API_BASE_URI'
  | 'INTEROP_PROVINCE_TERRITORY_STATE_BASE_URI'
  | 'INTEROP_PROVINCE_TERRITORY_STATE_COUNTRIES_PATHNAME'
  | 'INTEROP_API_SUBSCRIPTION_KEY'
  | 'INTEROP_PROVINCE_TERRITORY_STATE_SUBSCRIPTION_KEY'
  | 'INTEROP_API_MAX_RETRIES'
  | 'INTEROP_API_BACKOFF_MS'
>;

@injectable()
export class DefaultProvinceTerritoryStateRepository implements ProvinceTerritoryStateRepository {
  private readonly log: Logger;
  private readonly serverConfig: DefaultProvinceTerritoryStateRepositoryServerConfig;
  private readonly httpClient: HttpClient;
  private readonly subscriptionKey: Redacted.Redacted<string>;
  private readonly countriesUrl: string;

  constructor(@inject(TYPES.ServerConfig) serverConfig: DefaultProvinceTerritoryStateRepositoryServerConfig, @inject(TYPES.HttpClient) httpClient: HttpClient) {
    this.log = createLogger('DefaultProvinceTerritoryStateRepository');
    this.serverConfig = serverConfig;
    this.httpClient = httpClient;
    this.subscriptionKey = this.serverConfig.INTEROP_PROVINCE_TERRITORY_STATE_SUBSCRIPTION_KEY ?? this.serverConfig.INTEROP_API_SUBSCRIPTION_KEY;
    this.countriesUrl = buildEndpointUrl(this.serverConfig.INTEROP_PROVINCE_TERRITORY_STATE_BASE_URI ?? this.serverConfig.INTEROP_API_BASE_URI, this.serverConfig.INTEROP_PROVINCE_TERRITORY_STATE_COUNTRIES_PATHNAME);
  }

  @Traced()
  async listAllProvinceTerritoryStates(): Promise<ProvinceTerritoryStateEntity[]> {
    this.log.trace('Fetching all province territory states');

    const url = new URL(this.countriesUrl);
    url.searchParams.set('$select', 'esdc_groupkey');
    url.searchParams.set('$filter', 'statecode eq 0 and esdc_groupkey ne null');
    url.searchParams.set('$expand', 'esdc_ProvinceTerritoryState_Countryid_esd($select=esdc_provinceterritorystateid,esdc_nameenglish,esdc_namefrench,esdc_internationalalphacode;$filter=statecode eq 0 and esdc_enabledentalapplicationportal eq true)');
    const response = await this.httpClient.instrumentedFetch('http.client.interop-api.province-territory-states.gets', url, {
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
      throwAppError('Province, territory, and state list failed.', ErrorCodes.API_REFDATA_PROVINCE_TERRITORY_STATE_LIST_FAILED);
    }

    const countriesWithprovinceTerritoryStates = (await response.json()) as CountriesWithProvinceTerritoryStates;
    const provinceTerritoryStateEntities: ProvinceTerritoryStateEntity[] = countriesWithprovinceTerritoryStates.value.flatMap((e) => e.esdc_ProvinceTerritoryState_Countryid_esd);
    this.log.trace('Provinces, territories, and states', { [ATTR_CDCP_REFERENCE_COUNT]: provinceTerritoryStateEntities.length });

    return provinceTerritoryStateEntities;
  }

  async findProvinceTerritoryStateById(id: string): Promise<Option.Option<ProvinceTerritoryStateEntity>> {
    this.log.debug('Fetching provinces, territories, and states');

    const provinceTerritoryStateEntities = await this.listAllProvinceTerritoryStates();
    const provinceTerritoryEntity = provinceTerritoryStateEntities.find((status) => status.esdc_provinceterritorystateid === id);

    if (!provinceTerritoryEntity) {
      this.log.debug('ProvinceTerritoryState not found');
      return Option.none();
    }

    this.log.trace('Returning province, territory, and state');
    return Option.some(provinceTerritoryEntity);
  }

  async findProvinceTerritoryStateByCode(code: string): Promise<Option.Option<ProvinceTerritoryStateEntity>> {
    this.log.debug('Fetching provinces, territories, and states');

    const provinceTerritoryStateEntities = await this.listAllProvinceTerritoryStates();
    const provinceTerritoryEntity = provinceTerritoryStateEntities.find((status) => status.esdc_internationalalphacode === code);

    if (!provinceTerritoryEntity) {
      this.log.debug('ProvinceTerritoryState not found');
      return Option.none();
    }

    this.log.trace('Returning province, territory, and state');
    return Option.some(provinceTerritoryEntity);
  }

  getMetadata(): Record<string, string> {
    return {
      countriesUrl: this.countriesUrl,
    };
  }

  async checkHealth(): Promise<void> {
    await this.listAllProvinceTerritoryStates();
  }
}

@injectable()
export class MockProvinceTerritoryStateRepository implements ProvinceTerritoryStateRepository {
  private readonly log: Logger;

  constructor() {
    this.log = createLogger('MockProvinceTerritoryStateRepository');
  }

  async listAllProvinceTerritoryStates(): Promise<ProvinceTerritoryStateEntity[]> {
    this.log.debug('Fetching all province territory states');
    const provinceTerritoryStateEntities = provinceTerritoryStateJsonDataSource.value.flatMap((e) => e.esdc_ProvinceTerritoryState_Countryid_esd);

    if (provinceTerritoryStateEntities.length === 0) {
      this.log.warn('No province territory states found', { [ATTR_CDCP_REFERENCE_COUNT]: 0 });
      return [];
    }

    this.log.trace('Returning province territory states', { [ATTR_CDCP_REFERENCE_COUNT]: provinceTerritoryStateEntities.length });
    return await Promise.resolve(provinceTerritoryStateEntities);
  }

  async findProvinceTerritoryStateById(id: string): Promise<Option.Option<ProvinceTerritoryStateEntity>> {
    this.log.debug('Fetching province territory state');

    const provinceTerritoryStateEntities = provinceTerritoryStateJsonDataSource.value.flatMap((e) => e.esdc_ProvinceTerritoryState_Countryid_esd);
    const provinceTerritoryStateEntity = provinceTerritoryStateEntities.find(({ esdc_provinceterritorystateid }) => esdc_provinceterritorystateid === id);

    if (!provinceTerritoryStateEntity) {
      this.log.debug('ProvinceTerritoryState not found');
      return Option.none();
    }

    return await Promise.resolve(Option.some(provinceTerritoryStateEntity));
  }

  async findProvinceTerritoryStateByCode(code: string): Promise<Option.Option<ProvinceTerritoryStateEntity>> {
    this.log.debug('Fetching province territory state');

    const provinceTerritoryStateEntities = provinceTerritoryStateJsonDataSource.value.flatMap((e) => e.esdc_ProvinceTerritoryState_Countryid_esd);
    const provinceTerritoryStateEntity = provinceTerritoryStateEntities.find(({ esdc_internationalalphacode }) => esdc_internationalalphacode === code);

    if (!provinceTerritoryStateEntity) {
      this.log.debug('ProvinceTerritoryState not found');
      return Option.none();
    }

    return await Promise.resolve(Option.some(provinceTerritoryStateEntity));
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
