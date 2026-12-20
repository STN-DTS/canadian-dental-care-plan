import { ContainerModule } from 'inversify';

import { TYPES } from '~/.server/constants';
import { getClientEnv, getEnv } from '~/.server/utils/env-utils';

/**
 * Defines the container module for configuration bindings.
 */
export function createConfigsContainerModule(): ContainerModule {
  return new ContainerModule((options) => {
    options.bind(TYPES.ClientConfig).toResolvedValue(getClientEnv).inSingletonScope();
    options.bind(TYPES.ServerConfig).toResolvedValue(getEnv).inSingletonScope();
  });
}
