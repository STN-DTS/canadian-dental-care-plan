import { Option, Redacted } from 'effect';
import { inject, injectable } from 'inversify';

import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import type { DocumentUploadReasonEntity, DocumentUploadReasonResponseEntity } from '~/.server/domain/entities';
import type { HttpClient } from '~/.server/http/http-client';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { ATTR_CDCP_REFERENCE_COUNT } from '~/.server/logging/log-attributes';
import { Traced } from '~/.server/observability/decorator';
import documentUploadReasonJsonDataSource from '~/.server/resources/power-platform/document-upload-reason.json';
import { throwAppError } from '~/.server/utils/error-utils';
import { buildEndpointUrl } from '~/.server/utils/url-utils';
import { HttpStatusCodes } from '~/constants/http-status-codes';
import { ErrorCodes } from '~/errors/error-codes';

export interface DocumentUploadReasonRepository {
  /**
   * Fetch all document upload reason entities.
   * @returns All document upload reason entities.
   */
  listAllDocumentUploadReasons(): Promise<ReadonlyArray<DocumentUploadReasonEntity>>;

  /**
   * Fetch a document upload reason entity by its id.
   * @param id The id of the document upload reason entity.
   * @returns The document upload reason entity or null if not found.
   */
  findDocumentUploadReasonById(id: string): Promise<Option.Option<DocumentUploadReasonEntity>>;

  /**
   * Retrieves metadata associated with the document upload reason repository.
   *
   * @returns A record where the keys and values are strings representing metadata information.
   */
  getMetadata(): Record<string, string>;

  /**
   * Performs a health check to ensure that the document upload reason repository is operational.
   *
   * @throws An error if the health check fails or the repository is unavailable.
   * @returns A promise that resolves when the health check completes successfully.
   */
  checkHealth(): Promise<void>;
}

type DefaultDocumentUploadReasonRepositoryServerConfig = Pick<
  ServerConfig,
  | 'HTTP_PROXY_URL'
  | 'INTEROP_API_BASE_URI'
  | 'INTEROP_DOCUMENT_UPLOAD_REASON_BASE_URI'
  | 'INTEROP_DOCUMENT_UPLOAD_REASON_PATHNAME'
  | 'INTEROP_API_SUBSCRIPTION_KEY'
  | 'INTEROP_DOCUMENT_UPLOAD_REASON_SUBSCRIPTION_KEY'
  | 'INTEROP_API_MAX_RETRIES'
  | 'INTEROP_API_BACKOFF_MS'
>;

@injectable()
export class DefaultDocumentUploadReasonRepository implements DocumentUploadReasonRepository {
  private readonly log: Logger;
  private readonly serverConfig: DefaultDocumentUploadReasonRepositoryServerConfig;
  private readonly httpClient: HttpClient;
  private readonly subscriptionKey: Redacted.Redacted<string>;
  private readonly documentUploadReasonsUrl: string;

  constructor(
    @inject(TYPES.ServerConfig) serverConfig: DefaultDocumentUploadReasonRepositoryServerConfig, //
    @inject(TYPES.HttpClient) httpClient: HttpClient,
  ) {
    this.log = createLogger('DefaultDocumentUploadReasonRepository');
    this.serverConfig = serverConfig;
    this.httpClient = httpClient;
    this.subscriptionKey = this.serverConfig.INTEROP_DOCUMENT_UPLOAD_REASON_SUBSCRIPTION_KEY ?? this.serverConfig.INTEROP_API_SUBSCRIPTION_KEY;
    this.documentUploadReasonsUrl = buildEndpointUrl(this.serverConfig.INTEROP_DOCUMENT_UPLOAD_REASON_BASE_URI ?? this.serverConfig.INTEROP_API_BASE_URI, this.serverConfig.INTEROP_DOCUMENT_UPLOAD_REASON_PATHNAME);
  }

  @Traced()
  async listAllDocumentUploadReasons(): Promise<ReadonlyArray<DocumentUploadReasonEntity>> {
    this.log.trace('Fetching all document upload reasons');

    const url = new URL(this.documentUploadReasonsUrl);
    url.searchParams.set('$select', 'esdc_documentuploadreasonid,esdc_nameenglish,esdc_namefrench');
    url.searchParams.set('$filter', 'statecode eq 0');
    const response = await this.httpClient.instrumentedFetch('http.client.interop-api.document-upload-reasons.gets', url, {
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
      throwAppError('Document upload reason list failed.', ErrorCodes.API_REFDATA_DOCUMENT_UPLOAD_REASON_LIST_FAILED);
    }

    const documentResponseEntity = (await response.json()) as DocumentUploadReasonResponseEntity;
    const documentUploadReasonEntities = documentResponseEntity.value;

    this.log.trace('DocumentUploadReasons', { [ATTR_CDCP_REFERENCE_COUNT]: documentUploadReasonEntities.length });
    return documentUploadReasonEntities;
  }

  async findDocumentUploadReasonById(id: string): Promise<Option.Option<DocumentUploadReasonEntity>> {
    this.log.debug('Fetching document upload reason');

    const documentUploadReasonEntities = await this.listAllDocumentUploadReasons();
    const documentEntity = documentUploadReasonEntities.find(({ esdc_documentuploadreasonid }) => esdc_documentuploadreasonid === id);

    if (!documentEntity) {
      this.log.debug('Document upload reason not found');
      return Option.none();
    }

    this.log.trace('Returning document upload reason');
    return Option.some(documentEntity);
  }

  getMetadata(): Record<string, string> {
    return {
      documentUploadReasonsUrl: this.documentUploadReasonsUrl,
    };
  }

  async checkHealth(): Promise<void> {
    await this.listAllDocumentUploadReasons();
  }
}

@injectable()
export class MockDocumentUploadReasonRepository implements DocumentUploadReasonRepository {
  private readonly log: Logger;

  constructor() {
    this.log = createLogger('MockDocumentUploadReasonRepository');
  }

  async listAllDocumentUploadReasons(): Promise<ReadonlyArray<DocumentUploadReasonEntity>> {
    this.log.debug('Fetching all document upload reasons');
    const documentUploadReasonEntities = documentUploadReasonJsonDataSource.value;

    if (documentUploadReasonEntities.length === 0) {
      this.log.warn('No document upload reasons found', { [ATTR_CDCP_REFERENCE_COUNT]: 0 });
      return [];
    }

    this.log.trace('Returning document upload reasons', { [ATTR_CDCP_REFERENCE_COUNT]: documentUploadReasonEntities.length });
    return await Promise.resolve(documentUploadReasonEntities);
  }

  async findDocumentUploadReasonById(id: string): Promise<Option.Option<DocumentUploadReasonEntity>> {
    this.log.debug('Fetching document upload reason');

    const documentUploadReasonEntities = documentUploadReasonJsonDataSource.value;
    const documentEntity = documentUploadReasonEntities.find(({ esdc_documentuploadreasonid }) => esdc_documentuploadreasonid === id);

    if (!documentEntity) {
      this.log.debug('Document upload reason not found');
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
