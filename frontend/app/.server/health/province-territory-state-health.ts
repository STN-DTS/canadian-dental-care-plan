import type { HealthCheck } from '@dts-stn/health-checks';
import { inject, injectable } from 'inversify';

import { getOrSet } from '~/.server/caching/cache';
import type { GlobalCache } from '~/.server/caching/cache';
import type { CacheFactory } from '~/.server/caching/cache-factory';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import type { ProvinceTerritoryStateRepository } from '~/.server/domain/repositories';
import { Traced } from '~/.server/observability/decorator';

@injectable()
export class ProvinceTerritoryStateHealthCheck implements HealthCheck {
  private readonly healthCache: GlobalCache;
  private readonly serverConfig: Pick<ServerConfig, 'HEALTH_CACHE_TTL'>;
  private readonly provinceTerritoryStateRepository: ProvinceTerritoryStateRepository;
  readonly name: string;
  readonly metadata?: Record<string, string>;

  constructor(
    @inject(TYPES.ServerConfig)
    serverConfig: Pick<ServerConfig, 'HEALTH_CACHE_TTL'>,
    @inject(TYPES.ProvinceTerritoryStateRepository) provinceTerritoryStateRepository: ProvinceTerritoryStateRepository,
    @inject(TYPES.CacheFactory) cacheFactory: CacheFactory,
  ) {
    this.healthCache = cacheFactory.getGlobalCache('HEALTH_PROVINCE_TERRITORY_STATE', { maxItems: 1, mode: 'memory' });
    this.serverConfig = serverConfig;
    this.provinceTerritoryStateRepository = provinceTerritoryStateRepository;
    this.name = 'provinceTerritoryState';
    this.metadata = this.provinceTerritoryStateRepository.getMetadata();
  }

  @Traced()
  async check(signal?: AbortSignal): Promise<void> {
    await getOrSet(this.healthCache, {
      key: 'healthy',
      ttl: this.serverConfig.HEALTH_CACHE_TTL,
      factory: async () => {
        await this.provinceTerritoryStateRepository.checkHealth();
        return true;
      },
    });
  }
}
