import { ContainerModule } from 'inversify';

import { DefaultBearerTokenResolver, DefaultTokenRolesExtractor } from '~/.server/auth';
import { AuthCookieConfig } from '~/.server/auth/auth-cookie-config';
import { AuthHandshakeConfig } from '~/.server/auth/auth-handshake-config';
import { DefaultAuthHandshakeCookieService } from '~/.server/auth/auth-handshake-cookie-service';
import { MemoryAuthHandshakeStore } from '~/.server/auth/auth-handshake-store-memory';
import { RedisAuthHandshakeStore } from '~/.server/auth/auth-handshake-store-redis';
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
    options.bind(TYPES.AuthCookieConfig).to(AuthCookieConfig).inSingletonScope();
    options.bind(TYPES.AuthHandshakeConfig).to(AuthHandshakeConfig).inSingletonScope();
    options.bind(TYPES.AuthHandshakeCookieService).to(DefaultAuthHandshakeCookieService).inSingletonScope();
    options
      .bind(TYPES.AuthHandshakeStore)
      .toResolvedValue(
        (serverConfig: ServerConfig, handshakeConfig: AuthHandshakeConfig) => {
          const { SESSION_STORAGE_TYPE, SESSION_KEY_PREFIX, SESSION_STORAGE_MEMORY_MAX_SIZE } = serverConfig;
          return SESSION_STORAGE_TYPE === 'redis' ? new RedisAuthHandshakeStore(SESSION_KEY_PREFIX, handshakeConfig.ttlSeconds) : new MemoryAuthHandshakeStore(SESSION_STORAGE_MEMORY_MAX_SIZE, handshakeConfig.ttlSeconds);
        },
        [TYPES.ServerConfig, TYPES.AuthHandshakeConfig],
      )
      .inSingletonScope();
    options.bind(TYPES.BearerTokenResolver).to(DefaultBearerTokenResolver).inSingletonScope();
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
