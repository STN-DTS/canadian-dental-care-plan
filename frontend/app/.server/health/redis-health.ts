import type { HealthCheck } from '@dts-stn/health-checks';
import { inject, injectable } from 'inversify';

import { getOrSet } from '~/.server/caching/cache';
import type { GlobalCache } from '~/.server/caching/cache';
import type { CacheFactory } from '~/.server/caching/cache-factory';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import type { RedisService } from '~/.server/data/redis/redis-service';
import { Traced } from '~/.server/observability/decorator';

@injectable()
export class RedisHealthCheck implements HealthCheck {
  private readonly healthCache: GlobalCache;
  private readonly serverConfig: Pick<ServerConfig, 'HEALTH_CACHE_TTL' | 'REDIS_USERNAME' | 'REDIS_STANDALONE_HOST' | 'REDIS_STANDALONE_PORT' | 'REDIS_SENTINEL_NAME' | 'REDIS_SENTINEL_HOST' | 'REDIS_SENTINEL_PORT' | 'REDIS_COMMAND_TIMEOUT_SECONDS'>;
  private readonly redisService: RedisService;
  readonly name: string;
  readonly metadata?: Record<string, string>;

  constructor(
    @inject(TYPES.ServerConfig)
    serverConfig: Pick<ServerConfig, 'HEALTH_CACHE_TTL' | 'REDIS_USERNAME' | 'REDIS_STANDALONE_HOST' | 'REDIS_STANDALONE_PORT' | 'REDIS_SENTINEL_NAME' | 'REDIS_SENTINEL_HOST' | 'REDIS_SENTINEL_PORT' | 'REDIS_COMMAND_TIMEOUT_SECONDS'>,
    @inject(TYPES.RedisService) redisService: RedisService,
    @inject(TYPES.CacheFactory) cacheFactory: CacheFactory,
  ) {
    this.healthCache = cacheFactory.getGlobalCache('HEALTH_REDIS', { maxItems: 1, mode: 'memory' });
    this.serverConfig = serverConfig;
    this.redisService = redisService;
    this.name = 'redis';
    this.metadata = {
      REDIS_USERNAME: this.serverConfig.REDIS_USERNAME ?? '',
      REDIS_STANDALONE_HOST: this.serverConfig.REDIS_STANDALONE_HOST,
      REDIS_STANDALONE_PORT: this.serverConfig.REDIS_STANDALONE_PORT.toString(),
      REDIS_SENTINEL_NAME: this.serverConfig.REDIS_SENTINEL_NAME ?? '',
      REDIS_SENTINEL_HOST: this.serverConfig.REDIS_SENTINEL_HOST,
      REDIS_SENTINEL_PORT: this.serverConfig.REDIS_SENTINEL_PORT.toString(),
      REDIS_COMMAND_TIMEOUT_SECONDS: this.serverConfig.REDIS_COMMAND_TIMEOUT_SECONDS.toString(),
    };
  }

  @Traced()
  async check(signal?: AbortSignal): Promise<void> {
    await getOrSet(this.healthCache, {
      key: 'healthy',
      ttl: this.serverConfig.HEALTH_CACHE_TTL,
      factory: async () => {
        await this.redisService.ping();
        return true;
      },
    });
  }
}
