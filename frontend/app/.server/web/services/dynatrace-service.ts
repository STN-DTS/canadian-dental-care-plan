import { ATTR_ERROR_TYPE } from '@opentelemetry/semantic-conventions';
import { Redacted } from 'effect';
import { inject, injectable } from 'inversify';

import { cacheKey, getOrSet } from '~/.server/caching/cache';
import type { GlobalCache } from '~/.server/caching/cache';
import type { CacheFactory } from '~/.server/caching/cache-factory';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { userLogAttributes } from '~/.server/logging/user-log-attributes';
import { Traced } from '~/.server/observability/decorator';
import type { DynatraceRumScriptDto } from '~/.server/web/dtos';
import type { DynatraceDtoMapper } from '~/.server/web/mappers';
import type { DynatraceRepository } from '~/.server/web/repositories';

export interface DynatraceService {
  /**
   * Retrieves the Dynatrace Real User Monitoring (RUM) script.
   *
   * Results, including `null` fallbacks, use the shared cache until the configured TTL expires.
   *
   * @returns A promise that resolves to the Dynatrace RUM script DTO,
   * or `null` if no RUM script is found or an error occurs during the retrieval
   */
  findDynatraceRumScript(): Promise<DynatraceRumScriptDto | null>;
}

@injectable()
export class DefaultDynatraceService implements DynatraceService {
  private readonly log: Logger;
  private readonly dynatraceDtoMapper: DynatraceDtoMapper;
  private readonly dynatraceRepository: DynatraceRepository;
  private readonly serverConfig: Pick<ServerConfig, 'DYNATRACE_API_RUM_SCRIPT_URI_CACHE_TTL_SECONDS' | 'DYNATRACE_API_RUM_SCRIPT_URI' | 'DYNATRACE_API_RUM_SCRIPT_TOKEN'>;
  private readonly rumScriptCache: GlobalCache;

  constructor(
    @inject(TYPES.DynatraceDtoMapper) dynatraceDtoMapper: DynatraceDtoMapper,
    @inject(TYPES.DynatraceRepository) dynatraceRepository: DynatraceRepository,
    @inject(TYPES.ServerConfig) serverConfig: Pick<ServerConfig, 'DYNATRACE_API_RUM_SCRIPT_URI_CACHE_TTL_SECONDS' | 'DYNATRACE_API_RUM_SCRIPT_URI' | 'DYNATRACE_API_RUM_SCRIPT_TOKEN'>,
    @inject(TYPES.CacheFactory) cacheFactory: CacheFactory,
  ) {
    this.log = createLogger('DefaultDynatraceService');
    this.rumScriptCache = cacheFactory.getGlobalCache('DYNATRACE_RUM_SCRIPT', { maxItems: 1, mode: 'shared' });
    this.dynatraceDtoMapper = dynatraceDtoMapper;
    this.dynatraceRepository = dynatraceRepository;
    this.serverConfig = serverConfig;
  }

  @Traced()
  async findDynatraceRumScript(): Promise<DynatraceRumScriptDto | null> {
    this.log.trace('Finding Dynatrace RUM script', userLogAttributes());

    return await getOrSet(this.rumScriptCache, {
      key: cacheKey([this.serverConfig.DYNATRACE_API_RUM_SCRIPT_URI ?? '', this.serverConfig.DYNATRACE_API_RUM_SCRIPT_TOKEN ? Redacted.value(this.serverConfig.DYNATRACE_API_RUM_SCRIPT_TOKEN) : '']),
      ttl: 1000 * this.serverConfig.DYNATRACE_API_RUM_SCRIPT_URI_CACHE_TTL_SECONDS,
      factory: async () => await this.fetchDynatraceRumScript(),
    });
  }

  private async fetchDynatraceRumScript(): Promise<DynatraceRumScriptDto | null> {
    try {
      const dynatraceRumScript = await this.dynatraceRepository.findDynatraceRumScript();

      if (!dynatraceRumScript) {
        this.log.info('No Dynatrace RUM script found; returning null.');
        return null;
      }

      const dynatraceRumScriptDto = this.dynatraceDtoMapper.mapDynatraceRumScriptToDynatraceRumScriptDto(dynatraceRumScript);
      this.log.info('Dynatrace RUM script mapped');
      return dynatraceRumScriptDto;
    } catch {
      this.log.warn('Could not retrieve Dynatrace RUM script; returning null', { [ATTR_ERROR_TYPE]: 'rum_script_retrieval_failed' });
      return null;
    }
  }
}
