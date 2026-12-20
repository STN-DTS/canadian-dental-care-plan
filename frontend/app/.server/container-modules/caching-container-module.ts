import { ContainerModule } from 'inversify';

import { DefaultCacheFactory } from '~/.server/caching/cache-factory';
import { TYPES } from '~/.server/constants';

/**
 * Defines the container module for cache bindings.
 */
export function createCachingContainerModule(): ContainerModule {
  return new ContainerModule((options) => {
    options.bind(TYPES.CacheFactory).to(DefaultCacheFactory).inSingletonScope();
  });
}
