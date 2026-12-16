import { Option } from 'effect';
import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { AppealUploadEligibilityDto } from '~/.server/domain/dtos';
import type { AppealUploadEligibilityResponseEntity } from '~/.server/domain/entities';
import type { AppealUploadEligibilityDtoMapper } from '~/.server/domain/mappers';
import type { AppealUploadEligibilityRepository } from '~/.server/domain/repositories';
import { DefaultAppealUploadEligibilityService } from '~/.server/domain/services/appeal-upload-eligibility-service';

function createService() {
  const mapper = mock<AppealUploadEligibilityDtoMapper>();
  const repository = mock<AppealUploadEligibilityRepository>();
  const service = new DefaultAppealUploadEligibilityService(mapper, repository);

  return { mapper, repository, service };
}

describe('DefaultAppealUploadEligibilityService', () => {
  it('fetches and maps appeal upload eligibility from the repository on each call', async () => {
    const { mapper, repository, service } = createService();
    const entityA = mock<AppealUploadEligibilityResponseEntity>();
    const entityB = mock<AppealUploadEligibilityResponseEntity>();
    const dtoA: AppealUploadEligibilityDto = { clientId: 'client-a', clientNumber: '111111', canUploadAppealDocuments: true };
    const dtoB: AppealUploadEligibilityDto = { clientId: 'client-b', clientNumber: '222222', canUploadAppealDocuments: false };

    repository.findAppealUploadEligibilityByClientNumber.mockResolvedValueOnce(Option.some(entityA)).mockResolvedValueOnce(Option.some(entityB));
    mapper.mapAppealUploadEligibilityResponseEntityToAppealUploadEligibilityDto.mockReturnValueOnce(dtoA).mockReturnValueOnce(dtoB);

    await expect(service.findAppealUploadEligibility('111111')).resolves.toEqual(Option.some(dtoA));
    await expect(service.findAppealUploadEligibility('222222')).resolves.toEqual(Option.some(dtoB));

    expect(repository.findAppealUploadEligibilityByClientNumber).toHaveBeenCalledTimes(2);
    expect(mapper.mapAppealUploadEligibilityResponseEntityToAppealUploadEligibilityDto).toHaveBeenCalledTimes(2);
  });

  it('returns Option.none() when no matching client record exists', async () => {
    const { mapper, repository, service } = createService();
    repository.findAppealUploadEligibilityByClientNumber.mockResolvedValue(Option.none());

    await expect(service.findAppealUploadEligibility('999999')).resolves.toEqual(Option.none());
    expect(mapper.mapAppealUploadEligibilityResponseEntityToAppealUploadEligibilityDto).not.toHaveBeenCalled();
  });

  it('propagates repository failures', async () => {
    const { repository, service } = createService();
    repository.findAppealUploadEligibilityByClientNumber.mockRejectedValueOnce(new Error('Power Platform unavailable'));

    await expect(service.findAppealUploadEligibility('111111')).rejects.toThrow('Power Platform unavailable');
  });
});
