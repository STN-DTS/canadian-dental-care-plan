import { inject, injectable } from 'inversify';

import type { AuthHandshakeConfigEnv } from '~/.server/auth/auth-handshake-config-schema';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants/types-constant';

type AuthHandshakeConfig_ServerConfig = Pick<ServerConfig, keyof AuthHandshakeConfigEnv>;

/**
 * Tunables for OIDC handshake storage and browser-binding cookies,
 * resolved once from the validated server config and registered as a singleton in Inversify DI.
 */
@injectable()
export class AuthHandshakeConfig {
  /** Lifetime in seconds for pending OIDC handshake transactions and browser-binding cookies. */
  readonly ttlSeconds: number;

  /** Maximum number of per-state browser-binding cookies retained per browser before pruning. */
  readonly maxCookies: number;

  constructor(@inject(TYPES.ServerConfig) serverConfig: AuthHandshakeConfig_ServerConfig) {
    this.ttlSeconds = serverConfig.AUTH_HANDSHAKE_TTL_SECONDS;
    this.maxCookies = serverConfig.AUTH_HANDSHAKE_MAX_COOKIES;
  }
}
