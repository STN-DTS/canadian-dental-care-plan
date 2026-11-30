import { Option } from 'effect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { CacheFactory } from '~/.server/caching/cache-factory';
import { LetterTypeNotFoundException } from '~/.server/domain/exceptions';
import type { LetterTypeDtoMapper } from '~/.server/domain/mappers';
import type { LetterTypeRepository } from '~/.server/domain/repositories';
import { DefaultLetterTypeService } from '~/.server/domain/services/letter-type-service';

import { createTestCacheFactory } from '../../caching/fixtures/test-cache-factory';
import type { TestCacheFactory } from '../../caching/fixtures/test-cache-factory';

function createService(cacheFactory: CacheFactory, invalidIds = ['invalid']) {
  const dto = { id: '1', nameEn: 'Letter', nameFr: 'Lettre' };
  const entity = { esdc_value: '1', esdc_cctlettertypeid: '1', esdc_portalnameenglish: 'Letter', esdc_portalnamefrench: 'Lettre', _esdc_parentid_value: null, esdc_ParentId: null };
  const repository = mock<LetterTypeRepository>();
  repository.listAllLetterTypes.mockResolvedValue([entity, { ...entity, esdc_value: 'invalid' }]);
  repository.findLetterTypeById.mockResolvedValue(Option.some(entity));
  const mapper = mock<LetterTypeDtoMapper>();
  mapper.mapLetterTypeEntitiesToLetterTypeDtos.mockImplementation((entities) => entities.map((letter) => ({ ...dto, id: letter.esdc_value })));
  mapper.mapLetterTypeEntityToLetterTypeDto.mockReturnValue(dto);
  mapper.mapLetterTypeDtoToLetterTypeLocalizedDto.mockImplementation((letter, locale) => ({ id: letter.id, name: locale === 'fr' ? letter.nameFr : letter.nameEn }));
  const service = new DefaultLetterTypeService(
    mapper,
    repository,
    {
      LOOKUP_SVC_ALL_LETTER_TYPES_CACHE_TTL_SECONDS: 10,
      LOOKUP_SVC_LETTER_TYPE_CACHE_TTL_SECONDS: 5,
      LOOKUP_SVC_LETTER_TYPE_CACHE_MAX_SIZE: 10,
      INVALID_LETTER_TYPE_IDS: invalidIds,
    },
    cacheFactory,
  );
  return { dto, entity, mapper, repository, service };
}

describe('DefaultLetterTypeService', () => {
  let cacheFactory: TestCacheFactory;

  beforeEach(() => {
    cacheFactory = createTestCacheFactory();
  });

  afterEach(async () => {
    await cacheFactory.close();
  });

  it('caches filtered DTO lists and items independently while preserving localization', async () => {
    vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z') });
    const { dto, entity, mapper, repository, service } = createService(cacheFactory);
    await expect(service.listLetterTypes()).resolves.toEqual([dto]);
    await service.listLetterTypes();
    expect(mapper.mapLetterTypeEntitiesToLetterTypeDtos).toHaveBeenCalledExactlyOnceWith([entity]);
    await expect(service.getLocalizedLetterTypeById('1', 'en')).resolves.toEqual({ id: '1', name: 'Letter' });
    await expect(service.getLocalizedLetterTypeById('1', 'fr')).resolves.toEqual({ id: '1', name: 'Lettre' });
    expect(repository.findLetterTypeById).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(5001);
    await service.listLetterTypes();
    await service.getLetterTypeById('1');
    expect(repository.listAllLetterTypes).toHaveBeenCalledOnce();
    expect(repository.findLetterTypeById).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5000);
    await service.listLetterTypes();
    expect(repository.listAllLetterTypes).toHaveBeenCalledTimes(2);
  });

  it('does not cache invalid or missing IDs, or repository rejections', async () => {
    const { repository, service } = createService(cacheFactory);
    await expect(service.getLetterTypeById('invalid')).rejects.toThrow(LetterTypeNotFoundException);
    await expect(service.getLetterTypeById('invalid')).rejects.toThrow(LetterTypeNotFoundException);
    repository.findLetterTypeById.mockResolvedValue(Option.none());
    await expect(service.getLetterTypeById('missing')).rejects.toThrow(LetterTypeNotFoundException);
    await expect(service.getLetterTypeById('missing')).rejects.toThrow(LetterTypeNotFoundException);
    expect(repository.findLetterTypeById).toHaveBeenCalledTimes(4);

    const error = new Error('Unavailable');
    repository.listAllLetterTypes.mockRejectedValueOnce(error);
    await expect(service.listLetterTypes()).rejects.toBe(error);
    await expect(service.listLetterTypes()).resolves.toHaveLength(1);
    expect(repository.listAllLetterTypes).toHaveBeenCalledTimes(2);
  });

  it('isolates shared lists and item lookups by their normalized exclusions', async () => {
    const unrestricted = createService(cacheFactory, []);
    await expect(unrestricted.service.listLetterTypes()).resolves.toHaveLength(2);
    await expect(unrestricted.service.getLetterTypeById('1')).resolves.toEqual(unrestricted.dto);

    const restricted = createService(cacheFactory, ['invalid', '1']);
    await expect(restricted.service.listLetterTypes()).resolves.toEqual([]);
    await expect(restricted.service.getLetterTypeById('1')).rejects.toThrow(LetterTypeNotFoundException);

    const equivalent = createService(cacheFactory, ['1', 'invalid', '1']);
    await expect(equivalent.service.listLetterTypes()).resolves.toEqual([]);
    expect(equivalent.repository.listAllLetterTypes).not.toHaveBeenCalled();
  });
});
