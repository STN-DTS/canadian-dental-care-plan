import { Option } from 'effect';
import { inject, injectable } from 'inversify';

import { cacheKey, getOrSet } from '~/.server/caching/cache';
import type { CacheFactory } from '~/.server/caching/cache-factory';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import type { LetterTypeDto, LetterTypeLocalizedDto } from '~/.server/domain/dtos';
import { LetterTypeNotFoundException } from '~/.server/domain/exceptions';
import type { LetterTypeDtoMapper } from '~/.server/domain/mappers';
import type { LetterTypeRepository } from '~/.server/domain/repositories';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { ATTR_CDCP_CACHE_ITEM_TTL_MS, ATTR_CDCP_CACHE_LIST_TTL_MS, ATTR_CDCP_LOCALE, ATTR_CDCP_REFERENCE_COUNT } from '~/.server/logging/log-attributes';

/**
 * Service interface for managing letter type data.
 */
export interface LetterTypeService {
  /**
   * Retrieves a list of all letter types.
   *
   * @returns An array of letter type DTOs.
   */
  listLetterTypes(): Promise<ReadonlyArray<LetterTypeDto>>;

  /**
   * Retrieves a specific letter type by its ID.
   *
   * @param id - The ID of the letter type to retrieve.
   * @returns The letter type DTO corresponding to the specified ID.
   * @throws {LetterTypeNotFoundException} If no letter type is found with the specified ID.
   */
  getLetterTypeById(id: string): Promise<LetterTypeDto>;

  /**
   * Retrieves a list of all letter types in the specified locale.
   *
   * @param locale - The desired locale (e.g., 'en' or 'fr').
   * @returns An array of letter type DTOs in the specified locale.
   */
  listLocalizedLetterTypes(locale: AppLocale): Promise<ReadonlyArray<LetterTypeLocalizedDto>>;

  /**
   * Retrieves a specific letter type by its ID in the specified locale.
   *
   * @param id - The ID of the letter type to retrieve.
   * @param locale - The desired locale (e.g., 'en' or 'fr').
   * @returns The letter type DTO corresponding to the specified ID in the given locale.
   * @throws {LetterTypeNotFoundException} If no letter type is found with the specified ID.
   */
  getLocalizedLetterTypeById(id: string, locale: AppLocale): Promise<LetterTypeLocalizedDto>;
}

@injectable()
export class DefaultLetterTypeService implements LetterTypeService {
  private readonly log: Logger;
  private readonly letterTypeDtoMapper: LetterTypeDtoMapper;
  private readonly letterTypeRepository: LetterTypeRepository;
  private readonly serverConfig: Pick<ServerConfig, 'LOOKUP_SVC_ALL_LETTER_TYPES_CACHE_TTL_SECONDS' | 'LOOKUP_SVC_LETTER_TYPE_CACHE_TTL_SECONDS' | 'LOOKUP_SVC_LETTER_TYPE_CACHE_MAX_SIZE' | 'INVALID_LETTER_TYPE_IDS'>;

  constructor(
    @inject(TYPES.LetterTypeDtoMapper) letterTypeDtoMapper: LetterTypeDtoMapper,
    @inject(TYPES.LetterTypeRepository) letterTypeRepository: LetterTypeRepository,
    @inject(TYPES.ServerConfig) serverConfig: Pick<ServerConfig, 'LOOKUP_SVC_ALL_LETTER_TYPES_CACHE_TTL_SECONDS' | 'LOOKUP_SVC_LETTER_TYPE_CACHE_TTL_SECONDS' | 'LOOKUP_SVC_LETTER_TYPE_CACHE_MAX_SIZE' | 'INVALID_LETTER_TYPE_IDS'>,
    @inject(TYPES.CacheFactory) cacheFactory: CacheFactory,
  ) {
    this.log = createLogger('DefaultLetterTypeService');
    this.letterTypeDtoMapper = letterTypeDtoMapper;
    this.letterTypeRepository = letterTypeRepository;
    this.serverConfig = serverConfig;
    this.init(cacheFactory);
  }

  private init(cacheFactory: CacheFactory): void {
    // Configure caching for letter type operations
    const allLetterTypesCacheTTL = 1000 * this.serverConfig.LOOKUP_SVC_ALL_LETTER_TYPES_CACHE_TTL_SECONDS;
    const letterTypeCacheTTL = 1000 * this.serverConfig.LOOKUP_SVC_LETTER_TYPE_CACHE_TTL_SECONDS;

    this.log.debug('Reference cache configured', { [ATTR_CDCP_CACHE_LIST_TTL_MS]: allLetterTypesCacheTTL, [ATTR_CDCP_CACHE_ITEM_TTL_MS]: letterTypeCacheTTL });

    const allLetterTypesCache = cacheFactory.getGlobalCache('LETTER_TYPE_SERVICE_ALL', { maxItems: 1, mode: 'shared' });
    const letterTypeCache = cacheFactory.getGlobalCache('LETTER_TYPE_SERVICE_BY_ID', { maxItems: this.serverConfig.LOOKUP_SVC_LETTER_TYPE_CACHE_MAX_SIZE, mode: 'shared' });
    const excludedIds = [...new Set(this.serverConfig.INVALID_LETTER_TYPE_IDS)].toSorted();
    const listLetterTypes = this.listLetterTypes.bind(this);
    const getLetterTypeById = this.getLetterTypeById.bind(this);
    this.listLetterTypes = async () => await getOrSet(allLetterTypesCache, { key: cacheKey(excludedIds), factory: listLetterTypes, ttl: allLetterTypesCacheTTL });
    this.getLetterTypeById = async (id) => await getOrSet(letterTypeCache, { key: cacheKey([id, ...excludedIds]), factory: async () => await getLetterTypeById(id), ttl: letterTypeCacheTTL });

    this.log.debug('DefaultLetterTypeService initiated.');
  }

  async listLetterTypes(): Promise<ReadonlyArray<LetterTypeDto>> {
    this.log.trace('Getting all letter types');
    const letterTypeEntities = await this.letterTypeRepository.listAllLetterTypes();
    const filteredLetterTypeEntities = letterTypeEntities.filter((letter) => !this.serverConfig.INVALID_LETTER_TYPE_IDS.includes(letter.esdc_value));
    const letterTypeDtos = this.letterTypeDtoMapper.mapLetterTypeEntitiesToLetterTypeDtos(filteredLetterTypeEntities);
    this.log.trace('Returning letter types', { [ATTR_CDCP_REFERENCE_COUNT]: letterTypeDtos.length });
    return letterTypeDtos;
  }

  async getLetterTypeById(id: string): Promise<LetterTypeDto> {
    this.log.trace('Getting letter type');

    const isInvalidId = this.serverConfig.INVALID_LETTER_TYPE_IDS.includes(id);
    const letterTypeEntity = await this.letterTypeRepository.findLetterTypeById(id);
    const letterTypeEntityOption = isInvalidId ? Option.none() : letterTypeEntity;

    if (Option.isNone(letterTypeEntityOption)) {
      throw new LetterTypeNotFoundException(`Letter type with id: [${id}] not found`);
    }

    const letterTypeDto = this.letterTypeDtoMapper.mapLetterTypeEntityToLetterTypeDto(Option.getOrThrow(letterTypeEntityOption));
    this.log.trace('Returning letter type');
    return letterTypeDto;
  }

  async listLocalizedLetterTypes(locale: AppLocale): Promise<ReadonlyArray<LetterTypeLocalizedDto>> {
    this.log.trace('Getting all localized letter types', { [ATTR_CDCP_LOCALE]: locale });
    const letterTypeDtos = await this.listLetterTypes();
    const localizedLetterTypeDtos = this.letterTypeDtoMapper.mapLetterTypeDtosToLetterTypeLocalizedDtos(letterTypeDtos, locale);
    this.log.trace('Returning localized letter types', { [ATTR_CDCP_LOCALE]: locale, [ATTR_CDCP_REFERENCE_COUNT]: localizedLetterTypeDtos.length });
    return localizedLetterTypeDtos;
  }

  async getLocalizedLetterTypeById(id: string, locale: AppLocale): Promise<LetterTypeLocalizedDto> {
    this.log.trace('Getting localized letter type', { [ATTR_CDCP_LOCALE]: locale });
    const letterTypeDto = await this.getLetterTypeById(id);
    const localizedLetterTypeDto = this.letterTypeDtoMapper.mapLetterTypeDtoToLetterTypeLocalizedDto(letterTypeDto, locale);
    this.log.trace('Returning localized letter type', { [ATTR_CDCP_LOCALE]: locale });
    return localizedLetterTypeDto;
  }
}
