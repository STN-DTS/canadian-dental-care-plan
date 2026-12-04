import { Option, Redacted } from 'effect';
import { inject, injectable } from 'inversify';

import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import type { CountryEntity, CountryResponseEntity } from '~/.server/domain/entities';
import type { HttpClient } from '~/.server/http/http-client';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { ATTR_CDCP_REFERENCE_COUNT } from '~/.server/logging/log-attributes';
import { Traced } from '~/.server/observability/decorator';
import countryJsonDataSource from '~/.server/resources/power-platform/country.json';
import { throwAppError } from '~/.server/utils/error-utils';
import { buildEndpointUrl } from '~/.server/utils/url-utils';
import { HttpStatusCodes } from '~/constants/http-status-codes';
import { ErrorCodes } from '~/errors/error-codes';

export interface CountryRepository {
  /**
   * Fetch all country entities.
   * @returns All country entities.
   */
  listAllCountries(): Promise<ReadonlyArray<CountryEntity>>;

  /**
   * Fetch a country entity by its id.
   * @param id The id of the country entity.
   * @returns The country entity or null if not found.
   */
  findCountryById(id: string): Promise<Option.Option<CountryEntity>>;

  /**
   * Retrieves metadata associated with the country repository.
   *
   * @returns A record where the keys and values are strings representing metadata information.
   */
  getMetadata(): Record<string, string>;

  /**
   * Performs a health check to ensure that the country repository is operational.
   *
   * @throws An error if the health check fails or the repository is unavailable.
   * @returns A promise that resolves when the health check completes successfully.
   */
  checkHealth(): Promise<void>;
}

export type DefaultCountryRepositoryServerConfig = Pick<
  ServerConfig,
  'HTTP_PROXY_URL' | 'INTEROP_API_BASE_URI' | 'INTEROP_COUNTRY_BASE_URI' | 'INTEROP_COUNTRY_PATHNAME' | 'INTEROP_API_SUBSCRIPTION_KEY' | 'INTEROP_COUNTRY_SUBSCRIPTION_KEY' | 'INTEROP_API_MAX_RETRIES' | 'INTEROP_API_BACKOFF_MS'
>;

@injectable()
export class DefaultCountryRepository implements CountryRepository {
  private readonly log: Logger;
  private readonly serverConfig: DefaultCountryRepositoryServerConfig;
  private readonly httpClient: HttpClient;
  private readonly subscriptionKey: Redacted.Redacted<string>;
  private readonly countriesUrl: string;

  constructor(@inject(TYPES.ServerConfig) serverConfig: DefaultCountryRepositoryServerConfig, @inject(TYPES.HttpClient) httpClient: HttpClient) {
    this.log = createLogger('DefaultCountryRepository');
    this.serverConfig = serverConfig;
    this.httpClient = httpClient;
    this.subscriptionKey = this.serverConfig.INTEROP_COUNTRY_SUBSCRIPTION_KEY ?? this.serverConfig.INTEROP_API_SUBSCRIPTION_KEY;
    this.countriesUrl = buildEndpointUrl(this.serverConfig.INTEROP_COUNTRY_BASE_URI ?? this.serverConfig.INTEROP_API_BASE_URI, this.serverConfig.INTEROP_COUNTRY_PATHNAME);
  }

  @Traced()
  async listAllCountries(): Promise<ReadonlyArray<CountryEntity>> {
    this.log.trace('Fetching all countries');

    const url = new URL(this.countriesUrl);
    url.searchParams.set('$select', 'esdc_countryid,esdc_nameenglish,esdc_namefrench,esdc_countrycodealpha3');
    url.searchParams.set('$filter', 'statecode eq 0 and esdc_enabledentalapplicationportal eq true');
    const response = await this.httpClient.instrumentedFetch('http.client.interop-api.countries.gets', url, {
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
      throwAppError('Country list failed.', ErrorCodes.API_REFDATA_COUNTRY_LIST_FAILED);
    }

    const countryResponseEntity = (await response.json()) as CountryResponseEntity;
    const countryEntities = countryResponseEntity.value;

    this.log.trace('Countries', { [ATTR_CDCP_REFERENCE_COUNT]: countryEntities.length });
    return countryEntities;
  }

  async findCountryById(id: string): Promise<Option.Option<CountryEntity>> {
    this.log.debug('Fetching country');

    const countryEntities = await this.listAllCountries();
    const countryEntity = countryEntities.find((status) => status.esdc_countryid === id);

    if (!countryEntity) {
      this.log.debug('Country not found');
      return Option.none();
    }

    this.log.trace('Returning country');
    return Option.some(countryEntity);
  }

  getMetadata(): Record<string, string> {
    return {
      countriesUrl: this.countriesUrl,
    };
  }

  async checkHealth(): Promise<void> {
    await this.listAllCountries();
  }
}

@injectable()
export class MockCountryRepository implements CountryRepository {
  private readonly log: Logger;

  constructor() {
    this.log = createLogger('MockCountryRepository');
  }

  async listAllCountries(): Promise<ReadonlyArray<CountryEntity>> {
    this.log.debug('Fetching all countries');
    const countryEntities = countryJsonDataSource.value;

    if (countryEntities.length === 0) {
      this.log.warn('No countries found', { [ATTR_CDCP_REFERENCE_COUNT]: 0 });
      return [];
    }

    this.log.trace('Returning countries', { [ATTR_CDCP_REFERENCE_COUNT]: countryEntities.length });
    return await Promise.resolve(countryEntities);
  }

  async findCountryById(id: string): Promise<Option.Option<CountryEntity>> {
    this.log.debug('Fetching country');

    const countryEntities = countryJsonDataSource.value;
    const countryEntity = countryEntities.find(({ esdc_countryid }) => esdc_countryid === id);

    if (!countryEntity) {
      this.log.debug('Country not found');
      return Option.none();
    }

    return await Promise.resolve(Option.some(countryEntity));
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
