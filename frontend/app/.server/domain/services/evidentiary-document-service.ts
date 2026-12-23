import { inject, injectable } from 'inversify';

import { AUDIT_EVENT_EVIDENTIARY_DOCUMENTS_GET, AUDIT_EVENT_EVIDENTIARY_DOCUMENTS_METADATA_CREATE } from '~/.server/audit/audit-event-ids';
import type { AuditService } from '~/.server/audit/audit-service';
import { TYPES } from '~/.server/constants';
import type { CreateEvidentiaryDocumentMetadataRequest, CreateEvidentiaryDocumentMetadataResponseDto, EvidentiaryDocumentDto, EvidentiaryDocumentLocalizedDto, ListEvidentiaryDocumentsRequest } from '~/.server/domain/dtos';
import type { EvidentiaryDocumentDtoMapper } from '~/.server/domain/mappers';
import type { EvidentiaryDocumentRepository } from '~/.server/domain/repositories';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { ATTR_CDCP_LOCALE } from '~/.server/logging/log-attributes';
import { userLogAttributes } from '~/.server/logging/user-log-attributes';
import { Traced } from '~/.server/observability/decorator';

/**
 * A service that provides access to evidentiary document data.
 */
export interface EvidentiaryDocumentService {
  /**
   * Lists evidentiary documents based on the provided request object.
   *
   * @param listEvidentiaryDocumentsRequestDto The request object containing the client ID.
   * @returns A promise that resolves to an array of evidentiary document DTOs.
   */
  listEvidentiaryDocuments(listEvidentiaryDocumentsRequestDto: ListEvidentiaryDocumentsRequest): Promise<ReadonlyArray<EvidentiaryDocumentDto>>;

  /**
   * Lists evidentiary documents in the specified locale based on the provided request object.
   *
   * @param listEvidentiaryDocumentsRequestDto The request object containing the client ID.
   * @param locale The desired locale (e.g., 'en' or 'fr').
   * @returns A promise that resolves to an array of localized evidentiary document DTOs.
   */
  listLocalizedEvidentiaryDocuments(listEvidentiaryDocumentsRequestDto: ListEvidentiaryDocumentsRequest, locale: AppLocale): Promise<ReadonlyArray<EvidentiaryDocumentLocalizedDto>>;

  /**
   * Uploads evidentiary document metadata.
   *
   * @param createEvidentiaryDocumentMetadataRequest The request object containing the documents to upload.
   * @returns A promise that resolves to the upload response DTO.
   */
  createEvidentiaryDocumentMetadata(createEvidentiaryDocumentMetadataRequest: CreateEvidentiaryDocumentMetadataRequest): Promise<CreateEvidentiaryDocumentMetadataResponseDto>;
}

@injectable()
export class DefaultEvidentiaryDocumentService implements EvidentiaryDocumentService {
  private readonly evidentiaryDocumentRepository;
  private readonly evidentiaryDocumentDtoMapper;
  private readonly auditService: AuditService;
  private readonly log: Logger;

  constructor(
    @inject(TYPES.EvidentiaryDocumentRepository) evidentiaryDocumentRepository: EvidentiaryDocumentRepository,
    @inject(TYPES.EvidentiaryDocumentDtoMapper) evidentiaryDocumentDtoMapper: EvidentiaryDocumentDtoMapper,
    @inject(TYPES.AuditService) auditService: AuditService,
  ) {
    this.log = createLogger('DefaultEvidentiaryDocumentService');
    this.evidentiaryDocumentRepository = evidentiaryDocumentRepository;
    this.evidentiaryDocumentDtoMapper = evidentiaryDocumentDtoMapper;
    this.auditService = auditService;
  }

  @Traced()
  async listEvidentiaryDocuments(listEvidentiaryDocumentsRequest: ListEvidentiaryDocumentsRequest): Promise<ReadonlyArray<EvidentiaryDocumentDto>> {
    this.log.debug('Getting evidentiary documents', userLogAttributes());

    this.auditService.createAudit(AUDIT_EVENT_EVIDENTIARY_DOCUMENTS_GET);

    const findEvidentiaryDocumentsRequest = listEvidentiaryDocumentsRequest;
    const evidentiaryDocumentEntities = await this.evidentiaryDocumentRepository.findEvidentiaryDocuments(findEvidentiaryDocumentsRequest);

    const evidentiaryDocumentDtos = this.evidentiaryDocumentDtoMapper.mapEvidentiaryDocumentEntitiesToEvidentiaryDocumentDtos(evidentiaryDocumentEntities);

    this.log.trace('Returning evidentiary documents', userLogAttributes());
    return evidentiaryDocumentDtos;
  }

  @Traced()
  async listLocalizedEvidentiaryDocuments(listEvidentiaryDocumentsRequest: ListEvidentiaryDocumentsRequest, locale: AppLocale): Promise<ReadonlyArray<EvidentiaryDocumentLocalizedDto>> {
    this.log.debug('Getting localized evidentiary documents', { ...userLogAttributes(), [ATTR_CDCP_LOCALE]: locale });

    const evidentiaryDocumentDtos = await this.listEvidentiaryDocuments(listEvidentiaryDocumentsRequest);
    const localizedEvidentiaryDocumentDtos = this.evidentiaryDocumentDtoMapper.mapEvidentiaryDocumentDtosToEvidentiaryDocumentLocalizedDtos(evidentiaryDocumentDtos, locale);

    this.log.trace('Returning localized evidentiary documents', { ...userLogAttributes(), [ATTR_CDCP_LOCALE]: locale });
    return localizedEvidentiaryDocumentDtos;
  }

  @Traced()
  async createEvidentiaryDocumentMetadata(createEvidentiaryDocumentMetadataRequest: CreateEvidentiaryDocumentMetadataRequest): Promise<CreateEvidentiaryDocumentMetadataResponseDto> {
    this.log.debug('Uploading evidentiary document metadata', userLogAttributes());

    const documentEntities = this.evidentiaryDocumentDtoMapper.mapCreateEvidentiaryDocumentMetadataDtosToEntities(createEvidentiaryDocumentMetadataRequest.documents);

    const repositoryRequest = {
      clientId: createEvidentiaryDocumentMetadataRequest.clientId,
      documents: documentEntities,
    };

    const uploadResponseEntity = await this.evidentiaryDocumentRepository.createEvidentiaryDocumentMetadata(repositoryRequest);
    this.auditService.createAudit(AUDIT_EVENT_EVIDENTIARY_DOCUMENTS_METADATA_CREATE);

    const uploadResponseDto = this.evidentiaryDocumentDtoMapper.mapCreateEvidentiaryDocumentMetadataResponseEntityToDto(uploadResponseEntity);

    this.log.trace('Evidentiary document metadata response received', userLogAttributes());
    return uploadResponseDto;
  }
}
