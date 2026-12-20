/**
 * This module bootstraps the application by creating an Inversion of Control (IoC) container.
 * It uses InversifyJS to initialize and manage dependency injection across various modules.
 *
 * Bindings are transient by default, so each resolution builds a fresh graph.
 * Long-lived clients, caches and configuration are explicitly bound as
 * singletons and must never depend, even transitively, on `TYPES.AuthUser`.
 */
import { Container } from 'inversify';

import type { AppContainerProvider } from '~/.server/app-container-provider';
import { DefaultAppContainerProvider } from '~/.server/app-container-provider';
import { TYPES } from '~/.server/constants';
import {
  createAuthContainerModule,
  createCachingContainerModule,
  createConfigsContainerModule,
  createHealthContainerModule,
  createMappersContainerModule,
  createRepositoriesContainerModule,
  createRoutesContainerModule,
  createRoutesValidatorsContainerModule,
  createServicesContainerModule,
  createWebContainerModule,
} from '~/.server/container-modules';
import { createLogger } from '~/.server/logging';

let appContainerProviderInstance: AppContainerProvider | undefined;

/**
 * Returns the AppContainerProvider singleton instance.
 */
export function appContainer() {
  return (appContainerProviderInstance ??= new DefaultAppContainerProvider(createContainer()));
}

/**
 * Creates and configures a new IoC container instance.
 *
 * This function initializes the container by loading the necessary modules
 * in the correct order to ensure dependencies are properly injected.
 *
 * @param defaultScope - Production uses `Transient`. The `Singleton` test and
 * benchmark baseline would cache the user (or lack of one) at first resolution.
 */
export function createContainer(defaultScope: 'Singleton' | 'Transient' = 'Transient'): Container {
  const log = createLogger('container/createContainer');

  const container = new Container({ defaultScope });
  log.info('Creating IoC container');

  // Load configurations first to ensure `ServerConfig` is available
  // for conditional service bindings in other modules.
  container.load(createConfigsContainerModule());
  const serverConfig = container.get(TYPES.ServerConfig);

  // Load other container modules
  container.load(
    createAuthContainerModule(),
    createCachingContainerModule(),
    createHealthContainerModule(serverConfig),
    createMappersContainerModule(),
    createRepositoriesContainerModule(serverConfig),
    createRoutesContainerModule(),
    createRoutesValidatorsContainerModule(),
    createServicesContainerModule(serverConfig),
    createWebContainerModule(serverConfig),
  );

  log.info('IoC container created successfully');

  return container;
}
