import { Option } from 'effect';
import { inject, injectable } from 'inversify';

import { cacheKey, getOrSet } from '~/.server/caching/cache';
import type { GlobalCache } from '~/.server/caching/cache';
import type { CacheFactory } from '~/.server/caching/cache-factory';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import type { AppealUploadEligibilityDto } from '~/.server/domain/dtos';
import type { AppealUploadEligibilityDtoMapper } from '~/.server/domain/mappers';
import type { AppealUploadEligibilityRepository } from '~/.server/domain/repositories';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { ATTR_CDCP_CACHE_TTL_MS } from '~/.server/logging/log-attributes';
import { Traced } from '~/.server/observability/decorator';
import { secondsToMilliseconds } from '~/utils/units-utils';

/**
 * Service interface for determining appeal document upload eligibility.
 */
export interface AppealUploadEligibilityService {
  /**
   * Determines whether a client is eligible to upload appeal documents.
   *
   * @param clientNumber - The client number to check eligibility for.
   * @returns `Some` containing the eligibility DTO, or `None` if no matching client was found.
   */
  findAppealUploadEligibility(clientNumber: string): Promise<Option.Option<AppealUploadEligibilityDto>>;
}

type DefaultAppealUploadEligibilityServiceServerConfig = Pick<ServerConfig, 'LOOKUP_SVC_APPEAL_UPLOAD_ELIGIBILITY_CACHE_MAX_SIZE' | 'LOOKUP_SVC_APPEAL_UPLOAD_ELIGIBILITY_CACHE_TTL_SECONDS'>;

@injectable()
export class DefaultAppealUploadEligibilityService implements AppealUploadEligibilityService {
  private readonly log: Logger;
  private readonly appealUploadEligibilityDtoMapper: AppealUploadEligibilityDtoMapper;
  private readonly appealUploadEligibilityRepository: AppealUploadEligibilityRepository;
  private readonly cache: GlobalCache;
  private readonly cacheTtlMs: number;

  constructor(
    @inject(TYPES.AppealUploadEligibilityDtoMapper) appealUploadEligibilityDtoMapper: AppealUploadEligibilityDtoMapper,
    @inject(TYPES.AppealUploadEligibilityRepository) appealUploadEligibilityRepository: AppealUploadEligibilityRepository,
    @inject(TYPES.ServerConfig) serverConfig: DefaultAppealUploadEligibilityServiceServerConfig,
    @inject(TYPES.CacheFactory) cacheFactory: CacheFactory,
  ) {
    this.log = createLogger('DefaultAppealUploadEligibilityService');
    this.appealUploadEligibilityDtoMapper = appealUploadEligibilityDtoMapper;
    this.appealUploadEligibilityRepository = appealUploadEligibilityRepository;
    this.cacheTtlMs = secondsToMilliseconds(serverConfig.LOOKUP_SVC_APPEAL_UPLOAD_ELIGIBILITY_CACHE_TTL_SECONDS);
    this.cache = cacheFactory.getGlobalCache('APPEAL_UPLOAD_ELIGIBILITY_SERVICE_BY_CLIENT_NUMBER', {
      mode: 'shared',
      maxItems: serverConfig.LOOKUP_SVC_APPEAL_UPLOAD_ELIGIBILITY_CACHE_MAX_SIZE,
    });
    this.log.debug('Appeal upload eligibility cache configured', { [ATTR_CDCP_CACHE_TTL_MS]: this.cacheTtlMs });
  }

  @Traced()
  async findAppealUploadEligibility(clientNumber: string): Promise<Option.Option<AppealUploadEligibilityDto>> {
    this.log.trace('Getting appeal upload eligibility');

    const cached = await getOrSet<AppealUploadEligibilityDto | null>(this.cache, {
      key: cacheKey([clientNumber]),
      ttl: this.cacheTtlMs,
      factory: async () => await this.fetchAppealUploadEligibility(clientNumber),
    });

    this.log.trace('Returning appeal upload eligibility');
    return Option.fromNullOr(cached);
  }

  private async fetchAppealUploadEligibility(clientNumber: string): Promise<AppealUploadEligibilityDto | null> {
    const appealUploadEligibilityResponseEntityOption = await this.appealUploadEligibilityRepository.findAppealUploadEligibilityByClientNumber(clientNumber);

    if (Option.isNone(appealUploadEligibilityResponseEntityOption)) {
      this.log.debug('No client record found for appeal upload eligibility');
      return null;
    }

    return this.appealUploadEligibilityDtoMapper.mapAppealUploadEligibilityResponseEntityToAppealUploadEligibilityDto(Option.getOrThrow(appealUploadEligibilityResponseEntityOption));
  }
}
