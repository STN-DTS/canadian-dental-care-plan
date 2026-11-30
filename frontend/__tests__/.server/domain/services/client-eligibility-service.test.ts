import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { AuditService } from '~/.server/audit/audit-service';
import type { CacheFactory } from '~/.server/caching/cache-factory';
import type { ClientEligibilityDto } from '~/.server/domain/dtos';
import type { ClientEligibilityEntity } from '~/.server/domain/entities/client-eligibility-entity';
import type { ClientEligibilityDtoMapper } from '~/.server/domain/mappers';
import type { ClientEligibilityRepository } from '~/.server/domain/repositories';
import { DefaultClientEligibilityService } from '~/.server/domain/services/client-eligibility-service';

import { createTestCacheFactory } from '../../caching/fixtures/test-cache-factory';
import type { TestCacheFactory } from '../../caching/fixtures/test-cache-factory';

function createService(cacheFactory: CacheFactory) {
  const clientNumberByEntity = new WeakMap<ClientEligibilityEntity, string>();
  const mapper = mock<ClientEligibilityDtoMapper>();
  mapper.mapClientEligibilityRequestDtoToClientEligibilityRequestEntity.mockImplementation((dtos) =>
    dtos.map(({ clientNumber }) => ({ Applicant: { PersonClientNumberIdentification: { IdentificationID: clientNumber, IdentificationCategoryText: 'Client Number' } } })),
  );
  mapper.mapClientEligibilityEntityToClientEligibilityDto.mockImplementation((entity): ClientEligibilityDto => ({
    clientId: 'synthetic-client',
    clientNumber: clientNumberByEntity.get(entity)!,
    firstName: 'Synthetic',
    lastName: 'Applicant',
    earnings: [],
  }));
  const repository = mock<ClientEligibilityRepository>();
  repository.listClientEligibilitiesByClientNumbers.mockImplementation(async (request) => {
    await Promise.resolve();
    return request.map(({ Applicant }) => {
      const entity = mock<ClientEligibilityEntity>();
      clientNumberByEntity.set(entity, Applicant.PersonClientNumberIdentification.IdentificationID);
      return entity;
    });
  });
  const auditService = mock<AuditService>();
  const service = new DefaultClientEligibilityService(
    mapper,
    repository,
    auditService,
    {
      ELIGIBILITY_STATUS_CODE_ELIGIBLE: 'eligible',
      LOOKUP_SVC_CLIENT_ELIGIBILITY_CACHE_TTL_SECONDS: 60,
      LOOKUP_SVC_CLIENT_ELIGIBILITY_CACHE_MAX_SIZE: 10,
    },
    cacheFactory,
  );

  return { auditService, repository, service };
}

describe('DefaultClientEligibilityService', () => {
  let cacheFactory: TestCacheFactory;

  beforeEach(() => {
    cacheFactory = createTestCacheFactory();
  });

  afterEach(async () => {
    await cacheFactory.close();
  });

  describe('listClientEligibilitiesByClientNumbers', () => {
    it('reuses cached eligibility for the same client numbers in any order', async () => {
      const { repository, service } = createService(cacheFactory);

      const first = await service.listClientEligibilitiesByClientNumbers(['2', '1']);
      const second = await service.listClientEligibilitiesByClientNumbers(['1', '2', '1']);

      expect([...first.keys()]).toEqual(['2', '1']);
      expect(second).toEqual(first);
      expect(second).not.toBe(first);
      expect(second).toBeInstanceOf(Map);
      expect(repository.listClientEligibilitiesByClientNumbers).toHaveBeenCalledOnce();
    });

    it('fetches eligibility again for different client numbers', async () => {
      const { repository, service } = createService(cacheFactory);

      await service.listClientEligibilitiesByClientNumbers(['1']);
      const result = await service.listClientEligibilitiesByClientNumbers(['1', '2']);

      expect([...result.keys()]).toEqual(['1', '2']);
      expect(repository.listClientEligibilitiesByClientNumbers).toHaveBeenCalledTimes(2);
    });

    it('records an audit on every call, including cache hits', async () => {
      const { auditService, service } = createService(cacheFactory);

      await service.listClientEligibilitiesByClientNumbers(['1']);
      await service.listClientEligibilitiesByClientNumbers(['1']);

      expect(auditService.createAudit).toHaveBeenCalledTimes(2);
      expect(auditService.createAudit).toHaveBeenCalledWith('client-eligibility.number.get');
    });

    it('expires eligibility without a stale grace period and audits the refresh', async () => {
      vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z') });
      const { auditService, repository, service } = createService(cacheFactory);
      await service.listClientEligibilitiesByClientNumbers(['1']);
      await vi.advanceTimersByTimeAsync(60_001);
      const error = new Error('Unavailable');
      repository.listClientEligibilitiesByClientNumbers.mockRejectedValueOnce(error);

      await expect(service.listClientEligibilitiesByClientNumbers(['1'])).rejects.toBe(error);
      await expect(service.listClientEligibilitiesByClientNumbers(['1'])).resolves.toBeInstanceOf(Map);
      expect(repository.listClientEligibilitiesByClientNumbers).toHaveBeenCalledTimes(3);
      expect(auditService.createAudit).toHaveBeenCalledTimes(3);
    });

    it('keeps tuple boundaries distinct in eligibility cache keys', async () => {
      const { repository, service } = createService(cacheFactory);
      await service.listClientEligibilitiesByClientNumbers(['1', '23']);
      await service.listClientEligibilitiesByClientNumbers(['12', '3']);
      expect(repository.listClientEligibilitiesByClientNumbers).toHaveBeenCalledTimes(2);
    });
  });
});
