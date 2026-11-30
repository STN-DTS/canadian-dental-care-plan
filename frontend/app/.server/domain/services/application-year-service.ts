import { inject, injectable } from 'inversify';

import type { CacheFactory } from '~/.server/caching/cache-factory';
import type { LocalCache } from '~/.server/caching/local-cache';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import type { ApplicationYearResultDto } from '~/.server/domain/dtos';
import type { ApplicationYearDtoMapper } from '~/.server/domain/mappers';
import type { ApplicationYearRepository } from '~/.server/domain/repositories';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';

export interface ApplicationYearService {
  /**
   * Fetches the intake application year DTO for a given date
   *
   * @param date The date sent to get the intake application year result in ISO 8601 format (e.g., "2024-12-25").
   * @returns A promise containing the intake application year result DTO
   * @throws {ApplicationYearNotFoundException} If no matching intake application year is found for the given date
   */
  getIntakeApplicationYear(date: string): Promise<ApplicationYearResultDto>;

  /**
   * Fetches the renewal application year DTO for a given date
   *
   * @param date The date sent to get the renewal application year result in ISO 8601 format (e.g., "2024-12-25").
   * @returns A promise containing the renewal application year result DTO
   */
  getRenewalApplicationYear(date: string): Promise<ApplicationYearResultDto>;
}

@injectable()
export class DefaultApplicationYearService implements ApplicationYearService {
  private readonly intakeCache: LocalCache<ApplicationYearResultDto>;
  private readonly renewalCache: LocalCache<ApplicationYearResultDto>;
  private readonly log: Logger;
  private readonly applicationYearDtoMapper: ApplicationYearDtoMapper;
  private readonly applicationYearRepository: ApplicationYearRepository;
  private readonly serverConfig: Pick<ServerConfig, 'LOOKUP_SVC_APPLICATION_YEAR_CACHE_TTL_SECONDS' | 'LOOKUP_SVC_APPLICATION_YEAR_CACHE_MAX_SIZE'>;

  constructor(
    @inject(TYPES.ApplicationYearDtoMapper) applicationYearDtoMapper: ApplicationYearDtoMapper,
    @inject(TYPES.ApplicationYearRepository) applicationYearRepository: ApplicationYearRepository,
    @inject(TYPES.ServerConfig) serverConfig: Pick<ServerConfig, 'LOOKUP_SVC_APPLICATION_YEAR_CACHE_TTL_SECONDS' | 'LOOKUP_SVC_APPLICATION_YEAR_CACHE_MAX_SIZE'>,
    @inject(TYPES.CacheFactory) cacheFactory: CacheFactory,
  ) {
    this.log = createLogger('DefaultApplicationYearService');
    this.applicationYearDtoMapper = applicationYearDtoMapper;
    this.applicationYearRepository = applicationYearRepository;
    this.serverConfig = serverConfig;
    this.intakeCache = cacheFactory.createLocalCache<ApplicationYearResultDto>({
      maxItems: this.serverConfig.LOOKUP_SVC_APPLICATION_YEAR_CACHE_MAX_SIZE,
      ttlMilliseconds: this.serverConfig.LOOKUP_SVC_APPLICATION_YEAR_CACHE_TTL_SECONDS * 1000,
    });
    this.renewalCache = cacheFactory.createLocalCache<ApplicationYearResultDto>({
      maxItems: this.serverConfig.LOOKUP_SVC_APPLICATION_YEAR_CACHE_MAX_SIZE,
      ttlMilliseconds: this.serverConfig.LOOKUP_SVC_APPLICATION_YEAR_CACHE_TTL_SECONDS * 1000,
    });
  }

  async getIntakeApplicationYear(date: string): Promise<ApplicationYearResultDto> {
    return await this.intakeCache.getOrSet(date, () => {
      this.log.trace('Finding intake application year results');

      const intakeApplicationYearEntity = this.applicationYearRepository.getIntakeApplicationYear(date);
      const intakeApplicationYearResultDto = this.applicationYearDtoMapper.mapApplicationYearResultEntityToApplicationYearResultDto(intakeApplicationYearEntity);

      this.log.trace('Returning intake application year result');
      return intakeApplicationYearResultDto;
    });
  }

  async getRenewalApplicationYear(date: string): Promise<ApplicationYearResultDto> {
    return await this.renewalCache.getOrSet(date, () => {
      this.log.trace('Finding renewal application year results');

      const renewalApplicationYearEntity = this.applicationYearRepository.getRenewalApplicationYear(date);
      const renewalApplicationYearResultDto = this.applicationYearDtoMapper.mapApplicationYearResultEntityToApplicationYearResultDto(renewalApplicationYearEntity);

      this.log.trace('Returning renewal application year result');
      return renewalApplicationYearResultDto;
    });
  }
}
