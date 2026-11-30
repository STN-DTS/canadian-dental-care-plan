import { Option } from 'effect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { CacheFactory } from '~/.server/caching/cache-factory';
import { DocumentUploadReasonNotFoundException } from '~/.server/domain/exceptions';
import type { DocumentUploadReasonDtoMapper } from '~/.server/domain/mappers';
import type { DocumentUploadReasonRepository } from '~/.server/domain/repositories';
import { DefaultDocumentUploadReasonService } from '~/.server/domain/services/document-upload-reason-service';

import { createTestCacheFactory } from '../../caching/fixtures/test-cache-factory';
import type { TestCacheFactory } from '../../caching/fixtures/test-cache-factory';

function createService(cacheFactory: CacheFactory) {
  const dto = { id: '1', nameEn: 'Reason', nameFr: 'Motif' };
  const entity = { esdc_documentuploadreasonid: '1', esdc_nameenglish: 'Reason', esdc_namefrench: 'Motif' };
  const repository = mock<DocumentUploadReasonRepository>();
  repository.listAllDocumentUploadReasons.mockResolvedValue([entity]);
  repository.findDocumentUploadReasonById.mockResolvedValue(Option.some(entity));
  const mapper = mock<DocumentUploadReasonDtoMapper>();
  mapper.mapDocumentUploadReasonEntitiesToDocumentUploadReasonDtos.mockReturnValue([dto]);
  mapper.mapDocumentUploadReasonEntityToDocumentUploadReasonDto.mockReturnValue(dto);
  mapper.mapDocumentUploadReasonDtoToDocumentUploadReasonLocalizedDto.mockImplementation((reason, locale) => ({ id: reason.id, name: locale === 'fr' ? reason.nameFr : reason.nameEn }));
  const service = new DefaultDocumentUploadReasonService(
    mapper,
    repository,
    {
      LOOKUP_SVC_ALL_DOCUMENT_UPLOAD_REASONS_CACHE_TTL_SECONDS: 10,
      LOOKUP_SVC_DOCUMENT_UPLOAD_REASON_CACHE_TTL_SECONDS: 5,
      LOOKUP_SVC_DOCUMENT_UPLOAD_REASON_CACHE_MAX_SIZE: 10,
    },
    cacheFactory,
  );
  return { dto, mapper, repository, service };
}

describe('DefaultDocumentUploadReasonService', () => {
  let cacheFactory: TestCacheFactory;

  beforeEach(() => {
    cacheFactory = createTestCacheFactory();
  });

  afterEach(async () => {
    await cacheFactory.close();
  });

  it('caches DTOs with separate list and keyed TTLs while localizing each access', async () => {
    vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z') });
    const { dto, repository, service } = createService(cacheFactory);
    await expect(service.listDocumentUploadReasons()).resolves.toEqual([dto]);
    await service.listDocumentUploadReasons();
    await expect(service.getLocalizedDocumentUploadReasonById('1', 'en')).resolves.toEqual({ id: '1', name: 'Reason' });
    await expect(service.getLocalizedDocumentUploadReasonById('1', 'fr')).resolves.toEqual({ id: '1', name: 'Motif' });
    expect(repository.listAllDocumentUploadReasons).toHaveBeenCalledOnce();
    expect(repository.findDocumentUploadReasonById).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(5001);
    await service.listDocumentUploadReasons();
    await service.getDocumentUploadReasonById('1');
    expect(repository.listAllDocumentUploadReasons).toHaveBeenCalledOnce();
    expect(repository.findDocumentUploadReasonById).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5000);
    await service.listDocumentUploadReasons();
    expect(repository.listAllDocumentUploadReasons).toHaveBeenCalledTimes(2);
  });

  it('keeps different IDs separate and does not cache not-found failures', async () => {
    const { repository, service } = createService(cacheFactory);
    await service.getDocumentUploadReasonById('1');
    await service.getDocumentUploadReasonById('2');
    repository.findDocumentUploadReasonById.mockResolvedValue(Option.none());
    await expect(service.getDocumentUploadReasonById('missing')).rejects.toThrow(DocumentUploadReasonNotFoundException);
    await expect(service.getDocumentUploadReasonById('missing')).rejects.toThrow(DocumentUploadReasonNotFoundException);
    expect(repository.findDocumentUploadReasonById).toHaveBeenCalledTimes(4);
  });
});
