import { Option } from 'effect';
import { inject, injectable } from 'inversify';

import { cacheKey, getOrSet } from '~/.server/caching/cache';
import type { CacheFactory } from '~/.server/caching/cache-factory';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import type { ProvincialGovernmentInsurancePlanDto, ProvincialGovernmentInsurancePlanLocalizedDto } from '~/.server/domain/dtos';
import { ProvincialGovernmentInsurancePlanNotFoundException } from '~/.server/domain/exceptions';
import type { ProvincialGovernmentInsurancePlanDtoMapper } from '~/.server/domain/mappers';
import type { GovernmentInsurancePlanRepository } from '~/.server/domain/repositories';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { ATTR_CDCP_CACHE_ITEM_TTL_MS, ATTR_CDCP_CACHE_LIST_TTL_MS, ATTR_CDCP_LOCALE, ATTR_CDCP_REFERENCE_COUNT } from '~/.server/logging/log-attributes';

export interface ProvincialGovernmentInsurancePlanService {
  listProvincialGovernmentInsurancePlans(): Promise<ReadonlyArray<ProvincialGovernmentInsurancePlanDto>>;
  findProvincialGovernmentInsurancePlanById(id: string): Promise<Option.Option<ProvincialGovernmentInsurancePlanDto>>;
  getProvincialGovernmentInsurancePlanById(id: string): Promise<ProvincialGovernmentInsurancePlanDto>;
  listAndSortLocalizedProvincialGovernmentInsurancePlans(locale: AppLocale): Promise<ReadonlyArray<ProvincialGovernmentInsurancePlanLocalizedDto>>;
  findLocalizedProvincialGovernmentInsurancePlanById(id: string, locale: AppLocale): Promise<Option.Option<ProvincialGovernmentInsurancePlanLocalizedDto>>;
  getLocalizedProvincialGovernmentInsurancePlanById(id: string, locale: AppLocale): Promise<ProvincialGovernmentInsurancePlanLocalizedDto>;
}

@injectable()
export class DefaultProvincialGovernmentInsurancePlanService implements ProvincialGovernmentInsurancePlanService {
  private readonly log: Logger;
  private readonly provincialGovernmentInsurancePlanDtoMapper: ProvincialGovernmentInsurancePlanDtoMapper;
  private readonly governmentInsurancePlanRepository: GovernmentInsurancePlanRepository;
  private readonly serverConfig: Pick<
    ServerConfig,
    'LOOKUP_SVC_ALL_PROVINCIAL_GOVERNMENT_INSURANCE_PLANS_CACHE_TTL_SECONDS' | 'LOOKUP_SVC_PROVINCIAL_GOVERNMENT_INSURANCE_PLAN_CACHE_TTL_SECONDS' | 'LOOKUP_SVC_PROVINCIAL_GOVERNMENT_INSURANCE_PLAN_CACHE_MAX_SIZE'
  >;

  constructor(
    @inject(TYPES.ProvincialGovernmentInsurancePlanDtoMapper) provincialGovernmentInsurancePlanDtoMapper: ProvincialGovernmentInsurancePlanDtoMapper,
    @inject(TYPES.GovernmentInsurancePlanRepository) governmentInsurancePlanRepository: GovernmentInsurancePlanRepository,
    @inject(TYPES.ServerConfig) serverConfig: Pick<
      ServerConfig,
      'LOOKUP_SVC_ALL_PROVINCIAL_GOVERNMENT_INSURANCE_PLANS_CACHE_TTL_SECONDS' | 'LOOKUP_SVC_PROVINCIAL_GOVERNMENT_INSURANCE_PLAN_CACHE_TTL_SECONDS' | 'LOOKUP_SVC_PROVINCIAL_GOVERNMENT_INSURANCE_PLAN_CACHE_MAX_SIZE'
    >,
    @inject(TYPES.CacheFactory) cacheFactory: CacheFactory,
  ) {
    this.log = createLogger('DefaultProvincialGovernmentInsurancePlanService');
    this.provincialGovernmentInsurancePlanDtoMapper = provincialGovernmentInsurancePlanDtoMapper;
    this.governmentInsurancePlanRepository = governmentInsurancePlanRepository;
    this.serverConfig = serverConfig;
    this.init(cacheFactory);
  }

  private init(cacheFactory: CacheFactory): void {
    const allProvincialGovernmentInsurancePlansCacheTTL = 1000 * this.serverConfig.LOOKUP_SVC_ALL_PROVINCIAL_GOVERNMENT_INSURANCE_PLANS_CACHE_TTL_SECONDS;
    const provincialGovernmentInsurancePlanCacheTTL = 1000 * this.serverConfig.LOOKUP_SVC_PROVINCIAL_GOVERNMENT_INSURANCE_PLAN_CACHE_TTL_SECONDS;

    this.log.debug('Reference cache configured', { [ATTR_CDCP_CACHE_LIST_TTL_MS]: allProvincialGovernmentInsurancePlansCacheTTL, [ATTR_CDCP_CACHE_ITEM_TTL_MS]: provincialGovernmentInsurancePlanCacheTTL });

    const allPlansCache = cacheFactory.getGlobalCache('PROVINCIAL_GOVERNMENT_INSURANCE_PLAN_SERVICE_ALL', { maxItems: 1, mode: 'shared' });
    const findPlanCache = cacheFactory.getGlobalCache('PROVINCIAL_GOVERNMENT_INSURANCE_PLAN_SERVICE_FIND_BY_ID', { maxItems: this.serverConfig.LOOKUP_SVC_PROVINCIAL_GOVERNMENT_INSURANCE_PLAN_CACHE_MAX_SIZE, mode: 'shared' });
    const getPlanCache = cacheFactory.getGlobalCache('PROVINCIAL_GOVERNMENT_INSURANCE_PLAN_SERVICE_GET_BY_ID', { maxItems: this.serverConfig.LOOKUP_SVC_PROVINCIAL_GOVERNMENT_INSURANCE_PLAN_CACHE_MAX_SIZE, mode: 'shared' });
    const listProvincialGovernmentInsurancePlans = this.listProvincialGovernmentInsurancePlans.bind(this);
    const findProvincialGovernmentInsurancePlanById = this.findProvincialGovernmentInsurancePlanById.bind(this);
    const getProvincialGovernmentInsurancePlanById = this.getProvincialGovernmentInsurancePlanById.bind(this);
    this.listProvincialGovernmentInsurancePlans = async () => await getOrSet(allPlansCache, { key: 'ALL', factory: listProvincialGovernmentInsurancePlans, ttl: allProvincialGovernmentInsurancePlansCacheTTL });

    this.findProvincialGovernmentInsurancePlanById = async (id) => {
      const dto = await getOrSet<ProvincialGovernmentInsurancePlanDto | null>(findPlanCache, {
        key: cacheKey([id]),
        factory: async () => Option.getOrNull(await findProvincialGovernmentInsurancePlanById(id)),
        ttl: provincialGovernmentInsurancePlanCacheTTL,
      });

      return Option.fromNullishOr(dto);
    };

    this.getProvincialGovernmentInsurancePlanById = async (id) => await getOrSet(getPlanCache, { key: cacheKey([id]), factory: async () => await getProvincialGovernmentInsurancePlanById(id), ttl: provincialGovernmentInsurancePlanCacheTTL });

    this.log.debug('DefaultProvincialGovernmentInsurancePlanService initiated.');
  }

  async listProvincialGovernmentInsurancePlans(): Promise<ReadonlyArray<ProvincialGovernmentInsurancePlanDto>> {
    this.log.debug('Get all provincial government insurance plans');
    const governmentInsurancePlanEntities = await this.governmentInsurancePlanRepository.listAllGovernmentInsurancePlans();
    const provincialGovernmentInsurancePlanEntities = governmentInsurancePlanEntities.filter((entity) => entity._esdc_provinceterritorystateid_value !== null);
    const provincialGovernmentInsurancePlanDtos = this.provincialGovernmentInsurancePlanDtoMapper.mapGovernmentInsurancePlanEntitiesToProvincialGovernmentInsurancePlanDtos(provincialGovernmentInsurancePlanEntities);
    this.log.trace('Returning provincial government insurance plans', { [ATTR_CDCP_REFERENCE_COUNT]: provincialGovernmentInsurancePlanDtos.length });
    return provincialGovernmentInsurancePlanDtos;
  }

  async findProvincialGovernmentInsurancePlanById(id: string): Promise<Option.Option<ProvincialGovernmentInsurancePlanDto>> {
    this.log.debug('Finding provincial government insurance plan');
    const provincialGovernmentInsurancePlans = await this.listProvincialGovernmentInsurancePlans();
    const provincialGovernmentInsurancePlanDto = provincialGovernmentInsurancePlans.find((plan) => plan.id === id);

    if (!provincialGovernmentInsurancePlanDto) {
      this.log.trace('Provincial government insurance plan not found. Returning null');
      return Option.none();
    }

    this.log.trace('Returning provincial government insurance plan');
    return Option.some(provincialGovernmentInsurancePlanDto);
  }

  async getProvincialGovernmentInsurancePlanById(id: string): Promise<ProvincialGovernmentInsurancePlanDto> {
    this.log.debug('Get provincial government insurance plan');
    const provincialGovernmentInsurancePlanDtoOption = await this.findProvincialGovernmentInsurancePlanById(id);

    if (Option.isNone(provincialGovernmentInsurancePlanDtoOption)) {
      throw new ProvincialGovernmentInsurancePlanNotFoundException(`Provincial government insurance plan with id: [${id}] not found`);
    }

    const provincialGovernmentInsurancePlanDto = Option.getOrThrow(provincialGovernmentInsurancePlanDtoOption);

    this.log.trace('Returning provincial government insurance plan');
    return provincialGovernmentInsurancePlanDto;
  }

  async listAndSortLocalizedProvincialGovernmentInsurancePlans(locale: AppLocale): Promise<ReadonlyArray<ProvincialGovernmentInsurancePlanLocalizedDto>> {
    this.log.debug('Get and sort all localized provincial government insurance plans', { [ATTR_CDCP_LOCALE]: locale });
    const provincialGovernmentInsurancePlanDtos = await this.listProvincialGovernmentInsurancePlans();
    const provincialGovernmentInsurancePlanLocalizedDtos = this.provincialGovernmentInsurancePlanDtoMapper.mapProvincialGovernmentInsurancePlanDtosToProvincialGovernmentInsurancePlanLocalizedDtos(provincialGovernmentInsurancePlanDtos, locale);
    const sortedProvincialGovernmentInsurancePlanLocalizedDtos = this.sortLocalizedProvincialGovernmentInsurancePlanDtos(provincialGovernmentInsurancePlanLocalizedDtos, locale);
    this.log.trace('Returning localized and sorted provincial government insurance plans', { [ATTR_CDCP_LOCALE]: locale, [ATTR_CDCP_REFERENCE_COUNT]: sortedProvincialGovernmentInsurancePlanLocalizedDtos.length });
    return sortedProvincialGovernmentInsurancePlanLocalizedDtos;
  }

  async findLocalizedProvincialGovernmentInsurancePlanById(id: string, locale: AppLocale): Promise<Option.Option<ProvincialGovernmentInsurancePlanLocalizedDto>> {
    this.log.debug('Finding provincial government insurance plan', { [ATTR_CDCP_LOCALE]: locale });
    const provincialGovernmentInsurancePlanDto = await this.findProvincialGovernmentInsurancePlanById(id);

    if (Option.isNone(provincialGovernmentInsurancePlanDto)) {
      this.log.trace('Provincial government insurance plan not found. Returning null', { [ATTR_CDCP_LOCALE]: locale });
      return Option.none();
    }

    const provincialGovernmentInsurancePlanLocalizedDto = this.provincialGovernmentInsurancePlanDtoMapper.mapProvincialGovernmentInsurancePlanDtoToProvincialGovernmentInsurancePlanLocalizedDto(
      Option.getOrThrow(provincialGovernmentInsurancePlanDto),
      locale,
    );
    this.log.trace('Returning provincial government insurance plan', { [ATTR_CDCP_LOCALE]: locale });
    return Option.some(provincialGovernmentInsurancePlanLocalizedDto);
  }

  async getLocalizedProvincialGovernmentInsurancePlanById(id: string, locale: AppLocale): Promise<ProvincialGovernmentInsurancePlanLocalizedDto> {
    this.log.debug('Get localized provincial government insurance plan', { [ATTR_CDCP_LOCALE]: locale });
    const provincialGovernmentInsurancePlanDto = await this.getProvincialGovernmentInsurancePlanById(id);
    const provincialGovernmentInsurancePlanLocalizedDto = this.provincialGovernmentInsurancePlanDtoMapper.mapProvincialGovernmentInsurancePlanDtoToProvincialGovernmentInsurancePlanLocalizedDto(provincialGovernmentInsurancePlanDto, locale);
    this.log.trace('Returning localized provincial government insurance plan', { [ATTR_CDCP_LOCALE]: locale });
    return provincialGovernmentInsurancePlanLocalizedDto;
  }

  private sortLocalizedProvincialGovernmentInsurancePlanDtos(provincialGovernmentInsurancePlanLocalizedDtos: ReadonlyArray<ProvincialGovernmentInsurancePlanLocalizedDto>, locale: AppLocale): ReadonlyArray<ProvincialGovernmentInsurancePlanLocalizedDto> {
    const sortByNamePredicate = (a: ProvincialGovernmentInsurancePlanLocalizedDto, b: ProvincialGovernmentInsurancePlanLocalizedDto) => a.name.localeCompare(b.name, locale);
    return provincialGovernmentInsurancePlanLocalizedDtos.toSorted(sortByNamePredicate);
  }
}
