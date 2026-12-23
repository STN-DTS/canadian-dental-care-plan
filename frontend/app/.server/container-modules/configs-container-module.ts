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
    options.bind(TYPES.ClientConfig).toDynamicValue(() => getClientEnv());
    options.bind(TYPES.DynatraceRumConfig).to(DynatraceRumConfig).inSingletonScope();
    options.bind(TYPES.ServerConfig).toDynamicValue(() => getEnv());
    options.bind(TYPES.SessionStorageConfig).to(SessionStorageConfig).inSingletonScope();
  });
}
