import { Option } from 'effect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { CountryDto, CountryLocalizedDto } from '~/.server/domain/dtos';
import { CountryNotFoundException } from '~/.server/domain/exceptions';
import type { CountryDtoMapper } from '~/.server/domain/mappers';
import type { CountryRepository } from '~/.server/domain/repositories';
import type { CountryServiceImpl_ServiceConfig } from '~/.server/domain/services';
import { DefaultCountryService } from '~/.server/domain/services';

import { createTestCacheFactory } from '../../caching/fixtures/test-cache-factory';
import type { TestCacheFactory } from '../../caching/fixtures/test-cache-factory';

describe('DefaultCountryService', () => {
  const mockServerConfig: CountryServiceImpl_ServiceConfig = {
    CANADA_COUNTRY_ID: '1',
    LOOKUP_SVC_ALL_COUNTRIES_CACHE_TTL_SECONDS: 10,
    LOOKUP_SVC_COUNTRY_CACHE_TTL_SECONDS: 5,
    LOOKUP_SVC_COUNTRY_CACHE_MAX_SIZE: 10,
  };

  let cacheFactory: TestCacheFactory;

  beforeEach(() => {
    cacheFactory = createTestCacheFactory();
  });

  afterEach(async () => {
    await cacheFactory.close();
  });

  describe('cache', () => {
    it('shares DTOs across service instances and expires list and item caches independently', async () => {
      vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z') });
      const mapper = mock<CountryDtoMapper>();
      const repository = mock<CountryRepository>();
      const dto: CountryDto = { id: '1', nameEn: 'Canada', nameFr: 'Canada' };
      repository.listAllCountries.mockResolvedValue([]);
      repository.findCountryById.mockResolvedValue(Option.some({ esdc_countryid: '1', esdc_nameenglish: 'Canada', esdc_namefrench: 'Canada', esdc_countrycodealpha3: 'CAN' }));
      mapper.mapCountryEntitiesToCountryDtos.mockReturnValue([dto]);
      mapper.mapCountryEntityToCountryDto.mockReturnValue(dto);
      const service = new DefaultCountryService(mapper, repository, mockServerConfig, cacheFactory);
      const secondService = new DefaultCountryService(mapper, repository, mockServerConfig, cacheFactory);

      await expect(service.listCountries()).resolves.toEqual([dto]);
      await expect(secondService.listCountries()).resolves.toEqual([dto]);
      await expect(service.getCountryById('1')).resolves.toEqual(dto);
      await expect(secondService.getCountryById('1')).resolves.toEqual(dto);
      expect(repository.listAllCountries).toHaveBeenCalledOnce();
      expect(repository.findCountryById).toHaveBeenCalledOnce();

      await vi.advanceTimersByTimeAsync(5001);
      await service.listCountries();
      await service.getCountryById('1');
      expect(repository.listAllCountries).toHaveBeenCalledOnce();
      expect(repository.findCountryById).toHaveBeenCalledTimes(2);

      await vi.advanceTimersByTimeAsync(5000);
      await service.listCountries();
      expect(repository.listAllCountries).toHaveBeenCalledTimes(2);
    });

    it('does not retain missing items or repository rejections', async () => {
      const mapper = mock<CountryDtoMapper>();
      const repository = mock<CountryRepository>();
      const error = new Error('Unavailable');
      repository.findCountryById.mockResolvedValue(Option.none());
      repository.listAllCountries.mockRejectedValueOnce(error).mockResolvedValueOnce([]);
      mapper.mapCountryEntitiesToCountryDtos.mockReturnValue([]);
      const service = new DefaultCountryService(mapper, repository, mockServerConfig, cacheFactory);

      await expect(service.getCountryById('missing')).rejects.toThrow(CountryNotFoundException);
      await expect(service.getCountryById('missing')).rejects.toThrow(CountryNotFoundException);
      expect(repository.findCountryById).toHaveBeenCalledTimes(2);
      await expect(service.listCountries()).rejects.toBe(error);
      await expect(service.listCountries()).resolves.toEqual([]);
      expect(repository.listAllCountries).toHaveBeenCalledTimes(2);
    });
  });

  describe('listCountries', () => {
    it('fetches all countries', async () => {
      const mockCountryRepository = mock<CountryRepository>();
      mockCountryRepository.listAllCountries.mockResolvedValueOnce([
        {
          esdc_countryid: '1',
          esdc_nameenglish: 'Canada English',
          esdc_namefrench: 'Canada Français',
          esdc_countrycodealpha3: 'CAN',
        },
        {
          esdc_countryid: '2',
          esdc_nameenglish: 'United States English',
          esdc_namefrench: 'États-Unis Français',
          esdc_countrycodealpha3: 'USA',
        },
      ]);

      const mockDtos: CountryDto[] = [
        { id: '1', nameEn: 'Canada English', nameFr: 'Canada Français' },
        { id: '2', nameEn: 'United States English', nameFr: 'États-Unis Français' },
      ];

      const mockCountryDtoMapper = mock<CountryDtoMapper>();
      mockCountryDtoMapper.mapCountryEntitiesToCountryDtos.mockReturnValueOnce(mockDtos);

      const service = new DefaultCountryService(mockCountryDtoMapper, mockCountryRepository, mockServerConfig, cacheFactory);

      const dtos = await service.listCountries();

      expect(dtos).toEqual(mockDtos);
      expect(mockCountryRepository.listAllCountries).toHaveBeenCalledOnce();
      expect(mockCountryDtoMapper.mapCountryEntitiesToCountryDtos).toHaveBeenCalledOnce();
    });
  });

  describe('getCountry', () => {
    it('fetches country by id', async () => {
      const id = '1';
      const mockCountryRepository = mock<CountryRepository>();
      mockCountryRepository.findCountryById.mockResolvedValueOnce(
        Option.some({
          esdc_countryid: '1',
          esdc_nameenglish: 'Canada English',
          esdc_namefrench: 'Canada Français',
          esdc_countrycodealpha3: 'CAN',
        }),
      );

      const mockDto: CountryDto = { id: '1', nameEn: 'Canada English', nameFr: 'Canada Français' };

      const mockCountryDtoMapper = mock<CountryDtoMapper>();
      mockCountryDtoMapper.mapCountryEntityToCountryDto.mockReturnValueOnce(mockDto);

      const service = new DefaultCountryService(mockCountryDtoMapper, mockCountryRepository, mockServerConfig, cacheFactory);

      const dto = await service.getCountryById(id);

      expect(dto).toEqual(mockDto);
      expect(mockCountryRepository.findCountryById).toHaveBeenCalledOnce();
      expect(mockCountryDtoMapper.mapCountryEntityToCountryDto).toHaveBeenCalledOnce();
    });

    it('fetches country by id throws not found exception', async () => {
      const id = '1033';
      const mockCountryRepository = mock<CountryRepository>();
      mockCountryRepository.findCountryById.mockResolvedValueOnce(Option.none());

      const mockCountryDtoMapper = mock<CountryDtoMapper>();

      const service = new DefaultCountryService(mockCountryDtoMapper, mockCountryRepository, mockServerConfig, cacheFactory);

      await expect(service.getCountryById(id)).rejects.toThrow(CountryNotFoundException);
      expect(mockCountryRepository.findCountryById).toHaveBeenCalledOnce();
      expect(mockCountryDtoMapper.mapCountryEntityToCountryDto).not.toHaveBeenCalled();
    });
  });

  describe('listAndSortLocalizedCountries', () => {
    it('fetches and sorts localized countries with Canada first', async () => {
      const mockCountryRepository = mock<CountryRepository>();
      mockCountryRepository.listAllCountries.mockResolvedValueOnce([
        {
          esdc_countryid: '1',
          esdc_nameenglish: 'Canada English',
          esdc_namefrench: 'Canada Français',
          esdc_countrycodealpha3: 'CAN',
        },
        {
          esdc_countryid: '2',
          esdc_nameenglish: 'United States English',
          esdc_namefrench: 'États-Unis Français',
          esdc_countrycodealpha3: 'USA',
        },
        {
          esdc_countryid: '3',
          esdc_nameenglish: 'Australia English',
          esdc_namefrench: 'Australia Français',
          esdc_countrycodealpha3: 'AUS',
        },
      ]);

      const mockMappedCountryLocalizedDtos: CountryLocalizedDto[] = [
        { id: '1', name: 'Canada English' },
        { id: '2', name: 'United States English' },
        { id: '3', name: 'Australia English' },
      ];

      const expectedCountryLocalizedDtos: CountryLocalizedDto[] = [
        { id: '1', name: 'Canada English' },
        { id: '3', name: 'Australia English' },
        { id: '2', name: 'United States English' },
      ];

      const mockCountryDtoMapper = mock<CountryDtoMapper>();
      mockCountryDtoMapper.mapCountryEntitiesToCountryDtos.mockReturnValueOnce(mockMappedCountryLocalizedDtos.map(({ id, name }) => ({ id, nameEn: name, nameFr: name })));
      mockCountryDtoMapper.mapCountryDtosToCountryLocalizedDtos.mockReturnValueOnce(mockMappedCountryLocalizedDtos);

      const service = new DefaultCountryService(mockCountryDtoMapper, mockCountryRepository, mockServerConfig, cacheFactory);

      const dtos = await service.listAndSortLocalizedCountries('en');

      expect(dtos).toStrictEqual(expectedCountryLocalizedDtos);
      expect(mockCountryRepository.listAllCountries).toHaveBeenCalledOnce();
      expect(mockCountryDtoMapper.mapCountryDtosToCountryLocalizedDtos).toHaveBeenCalledOnce();
    });
  });

  describe('getLocalizedCountryById', () => {
    it('fetches localized country by id', async () => {
      const id = '1';
      const mockCountryRepository = mock<CountryRepository>();
      mockCountryRepository.findCountryById.mockResolvedValueOnce(
        Option.some({
          esdc_countryid: '1',
          esdc_nameenglish: 'Canada English',
          esdc_namefrench: 'Canada Français',
          esdc_countrycodealpha3: 'CAN',
        }),
      );

      const mockDto: CountryLocalizedDto = { id: '1', name: 'Canada English' };

      const mockCountryDtoMapper = mock<CountryDtoMapper>();
      mockCountryDtoMapper.mapCountryEntityToCountryDto.mockReturnValueOnce({ id: '1', nameEn: 'Canada English', nameFr: 'Canada Français' });
      mockCountryDtoMapper.mapCountryDtoToCountryLocalizedDto.mockReturnValueOnce(mockDto);

      const service = new DefaultCountryService(mockCountryDtoMapper, mockCountryRepository, mockServerConfig, cacheFactory);

      const dto = await service.getLocalizedCountryById(id, 'en');

      expect(dto).toEqual(mockDto);
      expect(mockCountryRepository.findCountryById).toHaveBeenCalledOnce();
      expect(mockCountryDtoMapper.mapCountryDtoToCountryLocalizedDto).toHaveBeenCalledOnce();
    });

    it('fetches localized country by id throws not found exception', async () => {
      const id = '1033';
      const mockCountryRepository = mock<CountryRepository>();
      mockCountryRepository.findCountryById.mockResolvedValueOnce(Option.none());

      const mockCountryDtoMapper = mock<CountryDtoMapper>();

      const service = new DefaultCountryService(mockCountryDtoMapper, mockCountryRepository, mockServerConfig, cacheFactory);

      await expect(service.getLocalizedCountryById(id, 'en')).rejects.toThrow(CountryNotFoundException);
      expect(mockCountryRepository.findCountryById).toHaveBeenCalledOnce();
      expect(mockCountryDtoMapper.mapCountryDtoToCountryLocalizedDto).not.toHaveBeenCalled();
    });
  });
});
