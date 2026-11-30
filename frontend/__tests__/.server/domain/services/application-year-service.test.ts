import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { ApplicationYearResultDto } from '~/.server/domain/dtos';
import type { ApplicationYearResultEntity } from '~/.server/domain/entities';
import type { ApplicationYearDtoMapper } from '~/.server/domain/mappers';
import type { ApplicationYearRepository } from '~/.server/domain/repositories';
import { DefaultApplicationYearService } from '~/.server/domain/services';

import { createTestCacheFactory } from '../../caching/fixtures/test-cache-factory';
import type { TestCacheFactory } from '../../caching/fixtures/test-cache-factory';

describe('DefaultApplicationYearService', () => {
  let cacheFactory: TestCacheFactory;

  beforeEach(() => {
    cacheFactory = createTestCacheFactory();
  });

  afterEach(async () => {
    await cacheFactory.close();
  });

  const mockIntakeApplicationYearEntity: ApplicationYearResultEntity = {
    BenefitApplicationYear: {
      BenefitApplicationYearIdentification: {
        IdentificationID: '9bb21bc9-028c-ef11-8a69-000d3a0a1a29',
      },
      BenefitApplicationYearTaxYear: {
        YearDate: '2024',
      },
      DependentEligibilityEndDate: {
        date: '2025-06-01',
      },
    },
  };

  const mockRenewalApplicationYearEntity: ApplicationYearResultEntity = {
    BenefitApplicationYear: {
      BenefitApplicationYearIdentification: {
        IdentificationID: '9bb21bc9-028c-ef11-8a69-000d3a0a1a29',
      },
      BenefitApplicationYearTaxYear: {
        YearDate: '2024',
      },
      DependentEligibilityEndDate: {
        date: '2025-06-30',
      },
    },
  };

  const mockIntakeApplicationYearResultDto: ApplicationYearResultDto = {
    applicationYearId: '9bb21bc9-028c-ef11-8a69-000d3a0a1a29',
    applicationYear: '2025',
    taxYear: '2024',
    dependentEligibilityEndDate: '2025-06-01',
  };

  const mockRenewalApplicationYearResultDto: ApplicationYearResultDto = {
    applicationYearId: '9bb21bc9-028c-ef11-8a69-000d3a0a1a29',
    applicationYear: '2025',
    taxYear: '2024',
    dependentEligibilityEndDate: '2025-06-30',
  };

  const mockServerConfig = { LOOKUP_SVC_APPLICATION_YEAR_CACHE_TTL_SECONDS: 10, LOOKUP_SVC_APPLICATION_YEAR_CACHE_MAX_SIZE: 10 };

  describe('getIntakeApplicationYear', () => {
    it('should return the correct intake application year DTO', async () => {
      const mockApplicationYearRepository = mock<ApplicationYearRepository>();
      mockApplicationYearRepository.getIntakeApplicationYear.mockReturnValue(mockIntakeApplicationYearEntity);

      const mockApplicationYearDtoMapper = mock<ApplicationYearDtoMapper>();
      mockApplicationYearDtoMapper.mapApplicationYearResultEntityToApplicationYearResultDto.mockReturnValue(mockIntakeApplicationYearResultDto);

      const service = new DefaultApplicationYearService(mockApplicationYearDtoMapper, mockApplicationYearRepository, mockServerConfig, cacheFactory);

      const result = await service.getIntakeApplicationYear('2024-01-01');

      expect(mockApplicationYearRepository.getIntakeApplicationYear).toHaveBeenCalledWith('2024-01-01');
      expect(mockApplicationYearDtoMapper.mapApplicationYearResultEntityToApplicationYearResultDto).toHaveBeenCalledWith(mockIntakeApplicationYearEntity);
      expect(result).toEqual(mockIntakeApplicationYearResultDto);
    });
  });

  describe('getRenewalApplicationYear', () => {
    it('should return the correct renewal application year DTO', async () => {
      const mockApplicationYearRepository = mock<ApplicationYearRepository>();
      mockApplicationYearRepository.getRenewalApplicationYear.mockReturnValue(mockRenewalApplicationYearEntity);

      const mockApplicationYearDtoMapper = mock<ApplicationYearDtoMapper>();
      mockApplicationYearDtoMapper.mapApplicationYearResultEntityToApplicationYearResultDto.mockReturnValue(mockRenewalApplicationYearResultDto);

      const service = new DefaultApplicationYearService(mockApplicationYearDtoMapper, mockApplicationYearRepository, mockServerConfig, cacheFactory);

      const result = await service.getRenewalApplicationYear('2024-01-01');

      expect(mockApplicationYearRepository.getRenewalApplicationYear).toHaveBeenCalledWith('2024-01-01');
      expect(mockApplicationYearDtoMapper.mapApplicationYearResultEntityToApplicationYearResultDto).toHaveBeenCalledWith(mockRenewalApplicationYearEntity);
      expect(result).toEqual(mockRenewalApplicationYearResultDto);
    });
  });

  describe('caching', () => {
    it('keeps intake and renewal DTOs separate for the same date', async () => {
      const repository = mock<ApplicationYearRepository>();
      repository.getIntakeApplicationYear.mockReturnValue(mockIntakeApplicationYearEntity);
      repository.getRenewalApplicationYear.mockReturnValue(mockRenewalApplicationYearEntity);
      const mapper = mock<ApplicationYearDtoMapper>();
      mapper.mapApplicationYearResultEntityToApplicationYearResultDto.mockImplementation((entity) => (entity === mockIntakeApplicationYearEntity ? mockIntakeApplicationYearResultDto : mockRenewalApplicationYearResultDto));
      const service = new DefaultApplicationYearService(mapper, repository, mockServerConfig, cacheFactory);

      await expect(service.getIntakeApplicationYear('2024-01-01')).resolves.toBe(mockIntakeApplicationYearResultDto);
      await expect(service.getRenewalApplicationYear('2024-01-01')).resolves.toBe(mockRenewalApplicationYearResultDto);
      await expect(service.getIntakeApplicationYear('2024-01-01')).resolves.toBe(mockIntakeApplicationYearResultDto);
      await expect(service.getRenewalApplicationYear('2024-01-01')).resolves.toBe(mockRenewalApplicationYearResultDto);
      expect(repository.getIntakeApplicationYear).toHaveBeenCalledOnce();
      expect(repository.getRenewalApplicationYear).toHaveBeenCalledOnce();
    });

    it('should cache results for getIntakeApplicationYear', async () => {
      const mockApplicationYearRepository = mock<ApplicationYearRepository>();
      mockApplicationYearRepository.getIntakeApplicationYear.mockReturnValue(mockIntakeApplicationYearEntity);

      const mockApplicationYearDtoMapper = mock<ApplicationYearDtoMapper>();
      mockApplicationYearDtoMapper.mapApplicationYearResultEntityToApplicationYearResultDto.mockReturnValue(mockIntakeApplicationYearResultDto);

      const service = new DefaultApplicationYearService(mockApplicationYearDtoMapper, mockApplicationYearRepository, mockServerConfig, cacheFactory);

      const result1 = await service.getIntakeApplicationYear('2024-01-01');
      const result2 = await service.getIntakeApplicationYear('2024-01-01');

      expect(result1).toBe(mockIntakeApplicationYearResultDto);
      expect(result2).toBe(result1);
      expect(mockApplicationYearRepository.getIntakeApplicationYear).toHaveBeenCalledTimes(1);
      expect(mockApplicationYearDtoMapper.mapApplicationYearResultEntityToApplicationYearResultDto).toHaveBeenCalledTimes(1);
    });

    it('should cache results for getRenewalApplicationYear', async () => {
      const mockApplicationYearRepository = mock<ApplicationYearRepository>();
      mockApplicationYearRepository.getRenewalApplicationYear.mockReturnValue(mockRenewalApplicationYearEntity);

      const mockApplicationYearDtoMapper = mock<ApplicationYearDtoMapper>();
      mockApplicationYearDtoMapper.mapApplicationYearResultEntityToApplicationYearResultDto.mockReturnValue(mockRenewalApplicationYearResultDto);

      const service = new DefaultApplicationYearService(mockApplicationYearDtoMapper, mockApplicationYearRepository, mockServerConfig, cacheFactory);

      const result1 = await service.getRenewalApplicationYear('2024-01-01');
      const result2 = await service.getRenewalApplicationYear('2024-01-01');

      expect(result1).toBe(mockRenewalApplicationYearResultDto);
      expect(result2).toBe(result1);
      expect(mockApplicationYearRepository.getRenewalApplicationYear).toHaveBeenCalledTimes(1);
      expect(mockApplicationYearDtoMapper.mapApplicationYearResultEntityToApplicationYearResultDto).toHaveBeenCalledTimes(1);
    });

    it.each(['getIntakeApplicationYear', 'getRenewalApplicationYear'] as const)('should cache %s results separately for each date', async (method) => {
      const mockApplicationYearRepository = mock<ApplicationYearRepository>();
      const mockApplicationYearDtoMapper = mock<ApplicationYearDtoMapper>();
      mockApplicationYearRepository[method].mockImplementation((date) => (date === '2024-01-01' ? mockIntakeApplicationYearEntity : mockRenewalApplicationYearEntity));
      mockApplicationYearDtoMapper.mapApplicationYearResultEntityToApplicationYearResultDto.mockImplementation((entity) => ({ ...mockIntakeApplicationYearResultDto, applicationYear: entity === mockIntakeApplicationYearEntity ? '2024' : '2025' }));

      const service = new DefaultApplicationYearService(mockApplicationYearDtoMapper, mockApplicationYearRepository, mockServerConfig, cacheFactory);

      const results = await Promise.all(['2024-01-01', '2025-01-01', '2024-01-01', '2025-01-01'].map(async (date) => (await service[method](date)).applicationYear));

      expect(results).toEqual(['2024', '2025', '2024', '2025']);
      expect(mockApplicationYearRepository[method]).toHaveBeenCalledTimes(2);
    });

    it.each(['getIntakeApplicationYear', 'getRenewalApplicationYear'] as const)('expires %s results after the configured TTL', async (method) => {
      vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z') });
      const repository = mock<ApplicationYearRepository>();
      repository[method].mockReturnValue(mockIntakeApplicationYearEntity);
      const mapper = mock<ApplicationYearDtoMapper>();
      mapper.mapApplicationYearResultEntityToApplicationYearResultDto.mockReturnValue(mockIntakeApplicationYearResultDto);
      const service = new DefaultApplicationYearService(mapper, repository, mockServerConfig, cacheFactory);

      await expect(service[method]('2024-01-01')).resolves.toBe(mockIntakeApplicationYearResultDto);
      await service[method]('2024-01-01');
      expect(repository[method]).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(10_001);
      await expect(service[method]('2024-01-01')).resolves.toBe(mockIntakeApplicationYearResultDto);
      expect(repository[method]).toHaveBeenCalledTimes(2);
    });

    it.each(['getIntakeApplicationYear', 'getRenewalApplicationYear'] as const)('does not cache %s failures', async (method) => {
      const error = new Error('Unavailable');
      const repository = mock<ApplicationYearRepository>();
      repository[method]
        .mockImplementationOnce(() => {
          throw error;
        })
        .mockReturnValue(mockIntakeApplicationYearEntity);
      const mapper = mock<ApplicationYearDtoMapper>();
      mapper.mapApplicationYearResultEntityToApplicationYearResultDto.mockReturnValue(mockIntakeApplicationYearResultDto);
      const service = new DefaultApplicationYearService(mapper, repository, mockServerConfig, cacheFactory);

      await expect(service[method]('2024-01-01')).rejects.toBe(error);
      await expect(service[method]('2024-01-01')).resolves.toBe(mockIntakeApplicationYearResultDto);
      expect(repository[method]).toHaveBeenCalledTimes(2);
    });
  });
});
