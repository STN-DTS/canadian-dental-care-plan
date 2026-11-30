import type { HealthCheck } from '@dts-stn/health-checks';
import { inject, injectable } from 'inversify';

import { getOrSet } from '~/.server/caching/cache';
import type { GlobalCache } from '~/.server/caching/cache';
import type { CacheFactory } from '~/.server/caching/cache-factory';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import type { GovernmentInsurancePlanRepository } from '~/.server/domain/repositories';
import { Traced } from '~/.server/observability/decorator';

@injectable()
export class GovernmentInsurancePlanHealthCheck implements HealthCheck {
  private readonly healthCache: GlobalCache;
  private readonly serverConfig: Pick<ServerConfig, 'HEALTH_CACHE_TTL'>;
  private readonly governmentInsurancePlanRepository: GovernmentInsurancePlanRepository;
  readonly name: string;
  readonly metadata?: Record<string, string>;

  constructor(
    @inject(TYPES.ServerConfig)
    serverConfig: Pick<ServerConfig, 'HEALTH_CACHE_TTL'>,
    @inject(TYPES.GovernmentInsurancePlanRepository) governmentInsurancePlanRepository: GovernmentInsurancePlanRepository,
    @inject(TYPES.CacheFactory) cacheFactory: CacheFactory,
  ) {
    this.healthCache = cacheFactory.getGlobalCache('HEALTH_GOVERNMENT_INSURANCE_PLAN', { maxItems: 1, mode: 'memory' });
    this.serverConfig = serverConfig;
    this.governmentInsurancePlanRepository = governmentInsurancePlanRepository;
    this.name = 'governmentInsurancePlan';
    this.metadata = this.governmentInsurancePlanRepository.getMetadata();
  }

  @Traced()
  async check(signal?: AbortSignal): Promise<void> {
    await getOrSet(this.healthCache, {
      key: 'healthy',
      ttl: this.serverConfig.HEALTH_CACHE_TTL,
      factory: async () => {
        await this.governmentInsurancePlanRepository.checkHealth();
        return true;
      },
    });
  }
}
