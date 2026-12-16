import { Option, Redacted } from 'effect';
import { inject, injectable } from 'inversify';

import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import type { LetterTypeEntity, LetterTypeResponseEntity } from '~/.server/domain/entities';
import type { HttpClient } from '~/.server/http/http-client';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { ATTR_CDCP_REFERENCE_COUNT } from '~/.server/logging/log-attributes';
import { Traced } from '~/.server/observability/decorator';
import letterTypeJsonDataSource from '~/.server/resources/power-platform/letter-type.json';
import { throwAppError } from '~/.server/utils/error-utils';
import { buildEndpointUrl } from '~/.server/utils/url-utils';
import { HttpStatusCodes } from '~/constants/http-status-codes';
import { ErrorCodes } from '~/errors/error-codes';

export interface LetterTypeRepository {
  /**
   * Fetch all letter type entities.
   * @returns All letter type entities.
   */
  listAllLetterTypes(): Promise<ReadonlyArray<LetterTypeEntity>>;

  /**
   * Fetch a letter type entity by its id.
   * @param id The id of the letter type entity.
   * @returns The letter type entity or null if not found.
   */
  findLetterTypeById(id: string): Promise<Option.Option<LetterTypeEntity>>;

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

type DefaultLetterTypeRepositoryServerConfig = Pick<
  ServerConfig,
  'HTTP_PROXY_URL' | 'INTEROP_API_BASE_URI' | 'INTEROP_LETTER_TYPE_BASE_URI' | 'INTEROP_LETTER_TYPE_PATHNAME' | 'INTEROP_API_SUBSCRIPTION_KEY' | 'INTEROP_LETTER_TYPE_SUBSCRIPTION_KEY' | 'INTEROP_API_MAX_RETRIES' | 'INTEROP_API_BACKOFF_MS'
>;

@injectable()
export class DefaultLetterTypeRepository implements LetterTypeRepository {
  private readonly log: Logger;
  private readonly serverConfig: DefaultLetterTypeRepositoryServerConfig;
  private readonly httpClient: HttpClient;
  private readonly subscriptionKey: Redacted.Redacted<string>;
  private readonly letterTypesUrl: string;

  constructor(@inject(TYPES.ServerConfig) serverConfig: DefaultLetterTypeRepositoryServerConfig, @inject(TYPES.HttpClient) httpClient: HttpClient) {
    this.log = createLogger('DefaultLetterTypeRepository');
    this.serverConfig = serverConfig;
    this.httpClient = httpClient;
    this.subscriptionKey = this.serverConfig.INTEROP_LETTER_TYPE_SUBSCRIPTION_KEY ?? this.serverConfig.INTEROP_API_SUBSCRIPTION_KEY;
    this.letterTypesUrl = buildEndpointUrl(this.serverConfig.INTEROP_LETTER_TYPE_BASE_URI ?? this.serverConfig.INTEROP_API_BASE_URI, this.serverConfig.INTEROP_LETTER_TYPE_PATHNAME);
  }

  @Traced()
  async listAllLetterTypes(): Promise<ReadonlyArray<LetterTypeEntity>> {
    this.log.trace('Fetching all letter types');

    const url = new URL(this.letterTypesUrl);
    url.searchParams.set('$select', 'esdc_portalnameenglish,esdc_portalnamefrench,_esdc_parentid_value,esdc_value');
    url.searchParams.set('$filter', 'esdc_displayonportal eq 1 and statecode eq 0');
    url.searchParams.set('$expand', 'esdc_ParentId($select=esdc_portalnameenglish,esdc_portalnamefrench)');
    const response = await this.httpClient.instrumentedFetch('http.client.interop-api.letter-types.gets', url, {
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
      throwAppError('Letter type list failed.', ErrorCodes.API_REFDATA_LETTER_TYPE_LIST_FAILED);
    }

    const letterTypeResponseEntity = (await response.json()) as LetterTypeResponseEntity;
    const letterTypeEntities = letterTypeResponseEntity.value;

    this.log.trace('Letter types', { [ATTR_CDCP_REFERENCE_COUNT]: letterTypeEntities.length });
    return letterTypeEntities;
  }

  async findLetterTypeById(id: string): Promise<Option.Option<LetterTypeEntity>> {
    this.log.debug('Fetching letter type');

    const letterTypeEntities = await this.listAllLetterTypes();
    const letterTypeEntity = letterTypeEntities.find((letter) => letter.esdc_value === id);

    if (!letterTypeEntity) {
      this.log.debug('Letter type not found');
      return Option.none();
    }

    this.log.trace('Returning letter type');
    return Option.some(letterTypeEntity);
  }

  getMetadata(): Record<string, string> {
    return {
      letterTypesUrl: this.letterTypesUrl,
    };
  }

  async checkHealth(): Promise<void> {
    await this.listAllLetterTypes();
  }
}

@injectable()
export class MockLetterTypeRepository implements LetterTypeRepository {
  private readonly log: Logger;

  constructor() {
    this.log = createLogger('MockLetterTypeRepository');
  }

  async listAllLetterTypes(): Promise<ReadonlyArray<LetterTypeEntity>> {
    this.log.debug('Fetching all letter types');
    const letterTypeEntities = letterTypeJsonDataSource.value;

    this.log.trace('Returning letter types', { [ATTR_CDCP_REFERENCE_COUNT]: letterTypeEntities.length });
    return await Promise.resolve(letterTypeEntities);
  }

  async findLetterTypeById(id: string): Promise<Option.Option<LetterTypeEntity>> {
    this.log.debug('Fetching letter type');

    const letterTypeEntities = letterTypeJsonDataSource.value;
    const letterTypeEntity = letterTypeEntities.find(({ esdc_value }) => esdc_value === id);

    if (!letterTypeEntity) {
      this.log.debug('Letter type not found');
      return Option.none();
    }

    return await Promise.resolve(Option.some(letterTypeEntity));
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
