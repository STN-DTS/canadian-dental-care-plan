import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { AuditService } from '~/.server/audit/audit-service';
import type { ClientEligibilityDto } from '~/.server/domain/dtos';
import type { ClientEligibilityEntity } from '~/.server/domain/entities/client-eligibility-entity';
import type { ClientEligibilityDtoMapper } from '~/.server/domain/mappers';
import type { ClientEligibilityRepository } from '~/.server/domain/repositories';
import { DefaultClientEligibilityService } from '~/.server/domain/services/client-eligibility-service';

function createService() {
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
  const service = new DefaultClientEligibilityService(mapper, repository, auditService);

  return { auditService, mapper, repository, service };
}

describe('DefaultClientEligibilityService', () => {
  describe('listClientEligibilitiesByClientNumbers', () => {
    it('deduplicates client numbers before querying the repository while preserving order', async () => {
      const { mapper, repository, service } = createService();

      const result = await service.listClientEligibilitiesByClientNumbers(['2', '1', '2']);

      expect([...result.keys()]).toEqual(['2', '1']);
      expect(result).toBeInstanceOf(Map);
      expect(mapper.mapClientEligibilityRequestDtoToClientEligibilityRequestEntity).toHaveBeenCalledExactlyOnceWith([{ clientNumber: '2' }, { clientNumber: '1' }]);
      expect(repository.listClientEligibilitiesByClientNumbers).toHaveBeenCalledOnce();
    });

    it('fetches fresh eligibility and records an audit on every call', async () => {
      const { auditService, repository, service } = createService();

      await service.listClientEligibilitiesByClientNumbers(['1']);
      await service.listClientEligibilitiesByClientNumbers(['1']);

      expect(repository.listClientEligibilitiesByClientNumbers).toHaveBeenCalledTimes(2);
      expect(auditService.createAudit).toHaveBeenCalledTimes(2);
      expect(auditService.createAudit).toHaveBeenCalledWith('client-eligibility.number.get');
    });

    it('propagates repository errors', async () => {
      const { auditService, repository, service } = createService();
      const error = new Error('Unavailable');
      repository.listClientEligibilitiesByClientNumbers.mockRejectedValueOnce(error);

      await expect(service.listClientEligibilitiesByClientNumbers(['1'])).rejects.toBe(error);
      expect(auditService.createAudit).toHaveBeenCalledOnce();
    });
  });
});
