import { Option } from 'effect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { CacheFactory } from '~/.server/caching/cache-factory';
import type { AppealUploadEligibilityDto } from '~/.server/domain/dtos';
import type { AppealUploadEligibilityResponseEntity } from '~/.server/domain/entities';
import type { AppealUploadEligibilityDtoMapper } from '~/.server/domain/mappers';
import type { AppealUploadEligibilityRepository } from '~/.server/domain/repositories';
import { DefaultAppealUploadEligibilityService } from '~/.server/domain/services/appeal-upload-eligibility-service';

import { createTestCacheFactory } from '../../caching/fixtures/test-cache-factory';
import type { TestCacheFactory } from '../../caching/fixtures/test-cache-factory';

function createService(cacheFactory: CacheFactory, ttlSeconds = 60) {
  const mapper = mock<AppealUploadEligibilityDtoMapper>();
  const repository = mock<AppealUploadEligibilityRepository>();
  const service = new DefaultAppealUploadEligibilityService(
    mapper,
    repository,
    {
      LOOKUP_SVC_APPEAL_UPLOAD_ELIGIBILITY_CACHE_MAX_SIZE: 10,
      LOOKUP_SVC_APPEAL_UPLOAD_ELIGIBILITY_CACHE_TTL_SECONDS: ttlSeconds,
    },
    cacheFactory,
  );

  return { mapper, repository, service };
}

describe('DefaultAppealUploadEligibilityService', () => {
  let cacheFactory: TestCacheFactory;

  beforeEach(() => {
    cacheFactory = createTestCacheFactory();
  });

  afterEach(async () => {
    vi.useRealTimers();
    await cacheFactory.close();
  });

  it('caches eligibility per client number and isolates different client numbers', async () => {
    const { mapper, repository, service } = createService(cacheFactory);
    const entityA = mock<AppealUploadEligibilityResponseEntity>();
    const entityB = mock<AppealUploadEligibilityResponseEntity>();
    const dtoA: AppealUploadEligibilityDto = { clientId: 'client-a', clientNumber: '111111', canUploadAppealDocuments: true };
    const dtoB: AppealUploadEligibilityDto = { clientId: 'client-b', clientNumber: '222222', canUploadAppealDocuments: false };

    repository.findAppealUploadEligibilityByClientNumber.mockResolvedValueOnce(Option.some(entityA)).mockResolvedValueOnce(Option.some(entityB));
    mapper.mapAppealUploadEligibilityResponseEntityToAppealUploadEligibilityDto.mockReturnValueOnce(dtoA).mockReturnValueOnce(dtoB);

    await expect(service.findAppealUploadEligibility('111111')).resolves.toEqual(Option.some(dtoA));
    await expect(service.findAppealUploadEligibility('111111')).resolves.toEqual(Option.some(dtoA));
    await expect(service.findAppealUploadEligibility('222222')).resolves.toEqual(Option.some(dtoB));

    expect(repository.findAppealUploadEligibilityByClientNumber).toHaveBeenCalledTimes(2);
    expect(mapper.mapAppealUploadEligibilityResponseEntityToAppealUploadEligibilityDto).toHaveBeenCalledTimes(2);
  });

  it('caches missing client records as Option.none() without re-querying the repository', async () => {
    const { repository, service } = createService(cacheFactory);
    repository.findAppealUploadEligibilityByClientNumber.mockResolvedValue(Option.none());

    await expect(service.findAppealUploadEligibility('999999')).resolves.toEqual(Option.none());
    await expect(service.findAppealUploadEligibility('999999')).resolves.toEqual(Option.none());

    expect(repository.findAppealUploadEligibilityByClientNumber).toHaveBeenCalledOnce();
  });

  it('propagates repository failures without caching them and refetches after TTL expiry', async () => {
    vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z').epochMilliseconds });
    const { mapper, repository, service } = createService(cacheFactory, 2);
    const entity = mock<AppealUploadEligibilityResponseEntity>();
    const dto: AppealUploadEligibilityDto = { clientId: 'client-a', clientNumber: '111111', canUploadAppealDocuments: true };

    repository.findAppealUploadEligibilityByClientNumber.mockRejectedValueOnce(new Error('Power Platform unavailable')).mockResolvedValueOnce(Option.some(entity)).mockResolvedValueOnce(Option.some(entity));
    mapper.mapAppealUploadEligibilityResponseEntityToAppealUploadEligibilityDto.mockReturnValue(dto);

    await expect(service.findAppealUploadEligibility('111111')).rejects.toThrow('Power Platform unavailable');
    await expect(service.findAppealUploadEligibility('111111')).resolves.toEqual(Option.some(dto));

    await vi.advanceTimersByTimeAsync(2_001);
    await expect(service.findAppealUploadEligibility('111111')).resolves.toEqual(Option.some(dto));

    expect(repository.findAppealUploadEligibilityByClientNumber).toHaveBeenCalledTimes(3);
  });
});
