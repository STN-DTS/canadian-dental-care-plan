import { ContainerModule } from 'inversify';

import { TYPES } from '~/.server/constants';
import { SessionStorageConfig } from '~/.server/routes/data/session-storage-config';
import { getClientEnv, getEnv } from '~/.server/utils/env-utils';
import { DynatraceRumConfig } from '~/.server/web/configs/dynatrace-rum-config';

/**
 * Defines the container module for configuration bindings.
 */
export function createConfigsContainerModule(): ContainerModule {
  return new ContainerModule((options) => {
    options.bind(TYPES.ClientConfig).toResolvedValue(getClientEnv).inSingletonScope();
    options.bind(TYPES.DynatraceRumConfig).to(DynatraceRumConfig).inSingletonScope();
    options.bind(TYPES.ServerConfig).toResolvedValue(getEnv).inSingletonScope();
    options.bind(TYPES.SessionStorageConfig).to(SessionStorageConfig).inSingletonScope();
  });
}
