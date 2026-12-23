import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { AuditService } from '~/.server/audit/audit-service';
import type { CreateEvidentiaryDocumentMetadataRequest, CreateEvidentiaryDocumentMetadataResponseDto, EvidentiaryDocumentDto, EvidentiaryDocumentLocalizedDto, ListEvidentiaryDocumentsRequest } from '~/.server/domain/dtos';
import type { CreateEvidentiaryDocumentMetadataResponseEntity, EvidentiaryDocumentEntity } from '~/.server/domain/entities';
import type { EvidentiaryDocumentDtoMapper } from '~/.server/domain/mappers';
import type { EvidentiaryDocumentRepository } from '~/.server/domain/repositories';
import { DefaultEvidentiaryDocumentService } from '~/.server/domain/services';

describe('DefaultEvidentiaryDocumentService', () => {
  const repository = mock<EvidentiaryDocumentRepository>();
  const mapper = mock<EvidentiaryDocumentDtoMapper>();
  const auditService = mock<AuditService>();

  const service = new DefaultEvidentiaryDocumentService(repository, mapper, auditService);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('audits listing evidentiary documents once when fetching localized documents', async () => {
    const request: ListEvidentiaryDocumentsRequest = { clientId: 'client-123' };
    const entities = [mock<EvidentiaryDocumentEntity>()];
    const dtos = [mock<EvidentiaryDocumentDto>()];
    const localizedDtos = [mock<EvidentiaryDocumentLocalizedDto>()];

    repository.findEvidentiaryDocuments.mockResolvedValue(entities);
    mapper.mapEvidentiaryDocumentEntitiesToEvidentiaryDocumentDtos.mockReturnValue(dtos);
    mapper.mapEvidentiaryDocumentDtosToEvidentiaryDocumentLocalizedDtos.mockReturnValue(localizedDtos);

    const result = await service.listLocalizedEvidentiaryDocuments(request, 'en');

    expect(result).toBe(localizedDtos);
    expect(auditService.createAudit).toHaveBeenCalledExactlyOnceWith('evidentiary-documents.get');
  });

  it('audits evidentiary document metadata creation after the repository succeeds', async () => {
    const request = mock<CreateEvidentiaryDocumentMetadataRequest>({ clientId: 'client-123', documents: [] });
    const responseEntity = mock<CreateEvidentiaryDocumentMetadataResponseEntity>();
    const responseDto = mock<CreateEvidentiaryDocumentMetadataResponseDto>();

    mapper.mapCreateEvidentiaryDocumentMetadataDtosToEntities.mockReturnValue([]);
    repository.createEvidentiaryDocumentMetadata.mockResolvedValue(responseEntity);
    mapper.mapCreateEvidentiaryDocumentMetadataResponseEntityToDto.mockReturnValue(responseDto);

    const result = await service.createEvidentiaryDocumentMetadata(request);

    expect(result).toBe(responseDto);
    expect(auditService.createAudit).toHaveBeenCalledExactlyOnceWith('evidentiary-documents.metadata.create');
  });

  it('does not audit evidentiary document metadata creation when the repository fails', async () => {
    const request = mock<CreateEvidentiaryDocumentMetadataRequest>({ clientId: 'client-123', documents: [] });
    const error = new Error('Repository unavailable');

    mapper.mapCreateEvidentiaryDocumentMetadataDtosToEntities.mockReturnValue([]);
    repository.createEvidentiaryDocumentMetadata.mockRejectedValue(error);

    await expect(service.createEvidentiaryDocumentMetadata(request)).rejects.toBe(error);
    expect(auditService.createAudit).not.toHaveBeenCalled();
  });
});
