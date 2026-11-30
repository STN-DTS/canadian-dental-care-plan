import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { ClientFriendlyStatusDto, ClientFriendlyStatusLocalizedDto } from '~/.server/domain/dtos';
import { ClientFriendlyStatusNotFoundException } from '~/.server/domain/exceptions';
import type { ClientFriendlyStatusDtoMapper } from '~/.server/domain/mappers';
import type { ClientFriendlyStatusRepository } from '~/.server/domain/repositories';
import type { ClientFriendlyStatusServiceImpl_ServerConfig } from '~/.server/domain/services';
import { DefaultClientFriendlyStatusService } from '~/.server/domain/services';

import { createTestCacheFactory } from '../../caching/fixtures/test-cache-factory';
import type { TestCacheFactory } from '../../caching/fixtures/test-cache-factory';

describe('DefaultClientFriendlyStatusService', () => {
  const mockServerConfig: ClientFriendlyStatusServiceImpl_ServerConfig = {
    LOOKUP_SVC_CLIENT_FRIENDLY_STATUS_CACHE_TTL_SECONDS: 5,
  };

  let cacheFactory: TestCacheFactory;

  beforeEach(() => {
    cacheFactory = createTestCacheFactory();
  });

  afterEach(async () => {
    await cacheFactory.close();
  });

  describe('cache', () => {
    it('refreshes client friendly statuses after the configured TTL', async () => {
      vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z') });

      // Reuse this ID in the repository fixture, mapper result, and lookup.
      const id = '1';
      const mockClientFriendlyStatusRepository = mock<ClientFriendlyStatusRepository>();
      mockClientFriendlyStatusRepository.listAllClientFriendlyStatuses.mockResolvedValue([
        {
          esdc_clientfriendlystatusid: id,
          esdc_descriptionenglish: 'You have qualified for the Canadian Dental Care Plan.',
          esdc_descriptionfrench: 'Vous êtes admissible au Régime canadien de soins dentaires.',
        },
      ]);

      const mockClientFriendlyStatusDtoMapper = mock<ClientFriendlyStatusDtoMapper>();
      mockClientFriendlyStatusDtoMapper.mapClientFriendlyStatusEntityToClientFriendlyStatusDto.mockReturnValue({
        id,
        nameEn: 'You have qualified for the Canadian Dental Care Plan.',
        nameFr: 'Vous êtes admissible au Régime canadien de soins dentaires.',
      });

      const service = new DefaultClientFriendlyStatusService(mockClientFriendlyStatusDtoMapper, mockClientFriendlyStatusRepository, mockServerConfig, cacheFactory);

      await service.getClientFriendlyStatusById(id);
      await service.getClientFriendlyStatusById(id);
      expect(mockClientFriendlyStatusRepository.listAllClientFriendlyStatuses).toHaveBeenCalledOnce();

      await vi.advanceTimersByTimeAsync(5001);
      await service.getClientFriendlyStatusById(id);

      expect(mockClientFriendlyStatusRepository.listAllClientFriendlyStatuses).toHaveBeenCalledTimes(2);
    });
  });

  describe('getClientFriendlyStatusById', () => {
    it('fetches client friendly status by id', async () => {
      const id = '1';
      const mockClientFriendlyStatusRepository = mock<ClientFriendlyStatusRepository>();
      mockClientFriendlyStatusRepository.listAllClientFriendlyStatuses.mockResolvedValueOnce([
        {
          esdc_clientfriendlystatusid: '1',
          esdc_descriptionenglish: 'You have qualified for the Canadian Dental Care Plan.',
          esdc_descriptionfrench: 'Vous êtes admissible au Régime canadien de soins dentaires.',
        },
      ]);

      const mockDto: ClientFriendlyStatusDto = {
        id: '1',
        nameEn: 'You have qualified for the Canadian Dental Care Plan.',
        nameFr: 'Vous êtes admissible au Régime canadien de soins dentaires.',
      };

      const mockClientFriendlyStatusDtoMapper = mock<ClientFriendlyStatusDtoMapper>();
      mockClientFriendlyStatusDtoMapper.mapClientFriendlyStatusEntityToClientFriendlyStatusDto.mockReturnValueOnce(mockDto);

      const service = new DefaultClientFriendlyStatusService(mockClientFriendlyStatusDtoMapper, mockClientFriendlyStatusRepository, mockServerConfig, cacheFactory);

      const dto = await service.getClientFriendlyStatusById(id);

      expect(dto).toEqual(mockDto);
      expect(mockClientFriendlyStatusRepository.listAllClientFriendlyStatuses).toHaveBeenCalledOnce();
      expect(mockClientFriendlyStatusDtoMapper.mapClientFriendlyStatusEntityToClientFriendlyStatusDto).toHaveBeenCalledOnce();
    });

    it('fetches client friendly status by id throws not found exception', async () => {
      const id = '1033';
      const mockClientFriendlyStatusRepository = mock<ClientFriendlyStatusRepository>();
      mockClientFriendlyStatusRepository.listAllClientFriendlyStatuses.mockResolvedValueOnce([]);

      const mockClientFriendlyStatusDtoMapper = mock<ClientFriendlyStatusDtoMapper>();

      const service = new DefaultClientFriendlyStatusService(mockClientFriendlyStatusDtoMapper, mockClientFriendlyStatusRepository, mockServerConfig, cacheFactory);

      await expect(service.getClientFriendlyStatusById(id)).rejects.toThrow(ClientFriendlyStatusNotFoundException);
      expect(mockClientFriendlyStatusRepository.listAllClientFriendlyStatuses).toHaveBeenCalledOnce();
      expect(mockClientFriendlyStatusDtoMapper.mapClientFriendlyStatusEntityToClientFriendlyStatusDto).not.toHaveBeenCalled();
    });
  });

  describe('getLocalizedClientFriendlyStatusById', () => {
    it('fetches localized client friendly status by id', async () => {
      const id = '1';
      const mockClientFriendlyStatusRepository = mock<ClientFriendlyStatusRepository>();
      mockClientFriendlyStatusRepository.listAllClientFriendlyStatuses.mockResolvedValueOnce([
        {
          esdc_clientfriendlystatusid: '1',
          esdc_descriptionenglish: 'You have qualified for the Canadian Dental Care Plan.',
          esdc_descriptionfrench: 'Vous êtes admissible au Régime canadien de soins dentaires.',
        },
      ]);

      const mockDto: ClientFriendlyStatusLocalizedDto = { id: '1', name: 'You have qualified for the Canadian Dental Care Plan.' };
      const mockClientFriendlyStatusDto: ClientFriendlyStatusDto = {
        id: '1',
        nameEn: 'You have qualified for the Canadian Dental Care Plan.',
        nameFr: 'Vous êtes admissible au Régime canadien de soins dentaires.',
      };

      const mockClientFriendlyStatusDtoMapper = mock<ClientFriendlyStatusDtoMapper>();
      mockClientFriendlyStatusDtoMapper.mapClientFriendlyStatusEntityToClientFriendlyStatusDto.mockReturnValueOnce(mockClientFriendlyStatusDto);
      mockClientFriendlyStatusDtoMapper.mapClientFriendlyStatusDtoToClientFriendlyStatusLocalizedDto.mockReturnValueOnce(mockDto);

      const service = new DefaultClientFriendlyStatusService(mockClientFriendlyStatusDtoMapper, mockClientFriendlyStatusRepository, mockServerConfig, cacheFactory);

      const dto = await service.getLocalizedClientFriendlyStatusById(id, 'en');

      expect(dto).toEqual(mockDto);
      expect(mockClientFriendlyStatusRepository.listAllClientFriendlyStatuses).toHaveBeenCalledOnce();
      expect(mockClientFriendlyStatusDtoMapper.mapClientFriendlyStatusDtoToClientFriendlyStatusLocalizedDto).toHaveBeenCalledOnce();
    });

    it('fetches localized client friendly status by id throws not found exception', async () => {
      const id = '1033';
      const mockClientFriendlyStatusRepository = mock<ClientFriendlyStatusRepository>();
      mockClientFriendlyStatusRepository.listAllClientFriendlyStatuses.mockResolvedValueOnce([]);

      const mockClientFriendlyStatusDtoMapper = mock<ClientFriendlyStatusDtoMapper>();

      const service = new DefaultClientFriendlyStatusService(mockClientFriendlyStatusDtoMapper, mockClientFriendlyStatusRepository, mockServerConfig, cacheFactory);

      await expect(service.getLocalizedClientFriendlyStatusById(id, 'en')).rejects.toThrow(ClientFriendlyStatusNotFoundException);
      expect(mockClientFriendlyStatusRepository.listAllClientFriendlyStatuses).toHaveBeenCalledOnce();
      expect(mockClientFriendlyStatusDtoMapper.mapClientFriendlyStatusDtoToClientFriendlyStatusLocalizedDto).not.toHaveBeenCalled();
    });
  });
});
