import { ContainerModule } from 'inversify';

import { DefaultBearerTokenResolver, DefaultTokenRolesExtractor } from '~/.server/auth';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import { findUser } from '~/.server/context/user-context';

/**
 * Defines the container module for authentication bindings.
 */
export function createAuthContainerModule(): ContainerModule {
  return new ContainerModule((options) => {
    // Read per resolution from AsyncLocalStorage; singletons must never depend on it.
    options
      .bind(TYPES.AuthUser)
      .toDynamicValue(() => findUser().valueOrUndefined)
      .inTransientScope();
    options.bind(TYPES.BearerTokenResolver).to(DefaultBearerTokenResolver);
    options
      .bind(TYPES.HealthTokenRolesExtractor)
      .toResolvedValue(
        (serverConfig: ServerConfig) => {
          const { HEALTH_AUTH_TOKEN_AUDIENCE, HEALTH_AUTH_TOKEN_ISSUER, HEALTH_AUTH_JWKS_URI } = serverConfig;
          return new DefaultTokenRolesExtractor(HEALTH_AUTH_TOKEN_AUDIENCE, HEALTH_AUTH_TOKEN_ISSUER, HEALTH_AUTH_JWKS_URI);
        },
        [TYPES.ServerConfig],
      )
      .inSingletonScope();
  });
}
