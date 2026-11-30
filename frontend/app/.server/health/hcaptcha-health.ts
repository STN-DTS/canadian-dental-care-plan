import type { HealthCheck } from '@dts-stn/health-checks';
import { inject, injectable } from 'inversify';

import { getOrSet } from '~/.server/caching/cache';
import type { GlobalCache } from '~/.server/caching/cache';
import type { CacheFactory } from '~/.server/caching/cache-factory';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import { Traced } from '~/.server/observability/decorator';
import type { HCaptchaRepository } from '~/.server/web/repositories';

@injectable()
export class HCaptchaHealthCheck implements HealthCheck {
  private readonly healthCache: GlobalCache;
  private readonly serverConfig: Pick<ServerConfig, 'HEALTH_CACHE_TTL'>;
  private readonly hCaptchaRepository: HCaptchaRepository;
  readonly name: string;
  readonly metadata?: Record<string, string>;

  constructor(
    @inject(TYPES.ServerConfig)
    serverConfig: Pick<ServerConfig, 'HEALTH_CACHE_TTL'>,
    @inject(TYPES.HCaptchaRepository) hCaptchaRepository: HCaptchaRepository,
    @inject(TYPES.CacheFactory) cacheFactory: CacheFactory,
  ) {
    this.healthCache = cacheFactory.getGlobalCache('HEALTH_HCAPTCHA', { maxItems: 1, mode: 'memory' });
    this.serverConfig = serverConfig;
    this.hCaptchaRepository = hCaptchaRepository;
    this.name = 'hCaptcha';
    this.metadata = this.hCaptchaRepository.getMetadata();
  }

  @Traced()
  async check(signal?: AbortSignal): Promise<void> {
    await getOrSet(this.healthCache, {
      key: 'healthy',
      ttl: this.serverConfig.HEALTH_CACHE_TTL,
      factory: async () => {
        await this.hCaptchaRepository.checkHealth();
        return true;
      },
    });
  }
}
