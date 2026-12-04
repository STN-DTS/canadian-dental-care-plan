import { Option, Redacted } from 'effect';
import { inject, injectable } from 'inversify';

import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import type { EvidentiaryDocumentTypeEntity, EvidentiaryDocumentTypeResponseEntity } from '~/.server/domain/entities';
import type { HttpClient } from '~/.server/http/http-client';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { ATTR_CDCP_REFERENCE_COUNT } from '~/.server/logging/log-attributes';
import { Traced } from '~/.server/observability/decorator';
import evidentiaryDocumentTypeJsonDataSource from '~/.server/resources/power-platform/evidentiary-document-type.json';
import { throwAppError } from '~/.server/utils/error-utils';
import { buildEndpointUrl } from '~/.server/utils/url-utils';
import { HttpStatusCodes } from '~/constants/http-status-codes';
import { ErrorCodes } from '~/errors/error-codes';

export interface EvidentiaryDocumentTypeRepository {
  /**
   * Fetch all evidentiary document type entities.
   * @returns All evidentiary document type entities.
   */
  listAllEvidentiaryDocumentTypes(): Promise<ReadonlyArray<EvidentiaryDocumentTypeEntity>>;

  /**
   * Fetch a evidentiary document type entity by its id.
   * @param id The id of the evidentiary document type entity.
   * @returns The evidentiary document type entity or null if not found.
   */
  findEvidentiaryDocumentTypeById(id: string): Promise<Option.Option<EvidentiaryDocumentTypeEntity>>;

  /**
   * Retrieves metadata associated with the evidentiary document type repository.
   *
   * @returns A record where the keys and values are strings representing metadata information.
   */
  getMetadata(): Record<string, string>;

  /**
   * Performs a health check to ensure that the evidentiary document type repository is operational.
   *
   * @throws An error if the health check fails or the repository is unavailable.
   * @returns A promise that resolves when the health check completes successfully.
   */
  checkHealth(): Promise<void>;
}

type DefaultEvidentiaryDocumentTypeRepositoryServerConfig = Pick<
  ServerConfig,
  | 'HTTP_PROXY_URL'
  | 'INTEROP_API_BASE_URI'
  | 'INTEROP_EVIDENTIARY_DOCUMENT_TYPE_BASE_URI'
  | 'INTEROP_EVIDENTIARY_DOCUMENT_TYPE_PATHNAME'
  | 'INTEROP_API_SUBSCRIPTION_KEY'
  | 'INTEROP_EVIDENTIARY_DOCUMENT_TYPE_SUBSCRIPTION_KEY'
  | 'INTEROP_API_MAX_RETRIES'
  | 'INTEROP_API_BACKOFF_MS'
>;

@injectable()
export class DefaultEvidentiaryDocumentTypeRepository implements EvidentiaryDocumentTypeRepository {
  private readonly log: Logger;
  private readonly serverConfig: DefaultEvidentiaryDocumentTypeRepositoryServerConfig;
  private readonly httpClient: HttpClient;
  private readonly subscriptionKey: Redacted.Redacted<string>;
  private readonly evidentiaryDocumentTypesUrl: string;

  constructor(
    @inject(TYPES.ServerConfig) serverConfig: DefaultEvidentiaryDocumentTypeRepositoryServerConfig, //
    @inject(TYPES.HttpClient) httpClient: HttpClient,
  ) {
    this.log = createLogger('DefaultEvidentiaryDocumentTypeRepository');
    this.serverConfig = serverConfig;
    this.httpClient = httpClient;
    this.subscriptionKey = this.serverConfig.INTEROP_EVIDENTIARY_DOCUMENT_TYPE_SUBSCRIPTION_KEY ?? this.serverConfig.INTEROP_API_SUBSCRIPTION_KEY;
    this.evidentiaryDocumentTypesUrl = buildEndpointUrl(this.serverConfig.INTEROP_EVIDENTIARY_DOCUMENT_TYPE_BASE_URI ?? this.serverConfig.INTEROP_API_BASE_URI, this.serverConfig.INTEROP_EVIDENTIARY_DOCUMENT_TYPE_PATHNAME);
  }

  @Traced()
  async listAllEvidentiaryDocumentTypes(): Promise<ReadonlyArray<EvidentiaryDocumentTypeEntity>> {
    this.log.trace('Fetching all evidentiary document types');

    const url = new URL(this.evidentiaryDocumentTypesUrl);
    url.searchParams.set('$select', 'esdc_evidentiarydocumenttypeid,esdc_value,esdc_nameenglish,esdc_namefrench,statecode');
    const response = await this.httpClient.instrumentedFetch('http.client.interop-api.evidentiary-document-types.gets', url, {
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
      throwAppError('Evidentiary document type list failed.', ErrorCodes.API_REFDATA_EVIDENTIARY_DOCUMENT_TYPE_LIST_FAILED);
    }

    const documentResponseEntity = (await response.json()) as EvidentiaryDocumentTypeResponseEntity;
    const documentTypeEntities = documentResponseEntity.value;

    this.log.trace('EvidentiaryDocumentTypes', { [ATTR_CDCP_REFERENCE_COUNT]: documentTypeEntities.length });
    return documentTypeEntities;
  }

  async findEvidentiaryDocumentTypeById(id: string): Promise<Option.Option<EvidentiaryDocumentTypeEntity>> {
    this.log.debug('Fetching evidentiary document type');

    const documentTypeEntities = await this.listAllEvidentiaryDocumentTypes();
    const documentEntity = documentTypeEntities.find(({ esdc_evidentiarydocumenttypeid }) => esdc_evidentiarydocumenttypeid === id);

    if (!documentEntity) {
      this.log.debug('Document type not found');
      return Option.none();
    }

    this.log.trace('Returning document');
    return Option.some(documentEntity);
  }

  getMetadata(): Record<string, string> {
    return {
      evidentiaryDocumentTypesUrl: this.evidentiaryDocumentTypesUrl,
    };
  }

  async checkHealth(): Promise<void> {
    await this.listAllEvidentiaryDocumentTypes();
  }
}

@injectable()
export class MockEvidentiaryDocumentTypeRepository implements EvidentiaryDocumentTypeRepository {
  private readonly log: Logger;

  constructor() {
    this.log = createLogger('MockEvidentiaryDocumentTypeRepository');
  }

  async listAllEvidentiaryDocumentTypes(): Promise<ReadonlyArray<EvidentiaryDocumentTypeEntity>> {
    this.log.debug('Fetching all evidentiary document types');
    const documentTypeEntities = evidentiaryDocumentTypeJsonDataSource.value;

    if (documentTypeEntities.length === 0) {
      this.log.warn('No evidentiary document types found', { [ATTR_CDCP_REFERENCE_COUNT]: 0 });
      return [];
    }

    this.log.trace('Returning evidentiary document types', { [ATTR_CDCP_REFERENCE_COUNT]: documentTypeEntities.length });
    return await Promise.resolve(documentTypeEntities);
  }

  async findEvidentiaryDocumentTypeById(id: string): Promise<Option.Option<EvidentiaryDocumentTypeEntity>> {
    this.log.debug('Fetching evidentiary document type');

    const documentTypeEntities = evidentiaryDocumentTypeJsonDataSource.value;
    const documentEntity = documentTypeEntities.find(({ esdc_evidentiarydocumenttypeid }) => esdc_evidentiarydocumenttypeid === id);

    if (!documentEntity) {
      this.log.debug('Document type not found');
      return Option.none();
    }

    return await Promise.resolve(Option.some(documentEntity));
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
