import type { Redacted } from 'effect';
import { inject, injectable } from 'inversify';

import type { AuthProviderConfig } from '~/.server/auth/auth-provider-config-schema';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants/types-constant';
import { throwAppError } from '~/.server/utils/error-utils';
import { ErrorCodes } from '~/errors/error-codes';

type OpenIdServiceConfig_ServerConfig = Pick<ServerConfig, 'HTTP_PROXY_URL'> & AuthProviderConfig;

/**
 * Settings for the iSAMS OIDC connectivity proof, read from the validated server config.
 */
@injectable()
export class OpenIdServiceConfig {
  readonly clientAssertionAudience: 'token-endpoint' | 'issuer';
  readonly clientId: string;
  readonly discoveryCacheTtlMs: number;
  readonly encryptionPrivateKey: Redacted.Redacted<string>;
  readonly httpProxyUrl?: string;
  readonly issuer: URL;
  readonly privateKey: Redacted.Redacted<string>;
  readonly privateKeyId: string;
  /** The exact registered redirect URI, kept as the configured string so it is sent unchanged. */
  readonly redirectUri: string;
  readonly scope: string;

  constructor(@inject(TYPES.ServerConfig) serverConfig: OpenIdServiceConfig_ServerConfig) {
    if (serverConfig.AUTH_PROVIDER !== 'oidc') {
      throwAppError('OpenID service requires AUTH_PROVIDER=oidc.', ErrorCodes.PLT_CONFIG_AUTH_PROVIDER_INVALID);
    }

    this.clientAssertionAudience = serverConfig.AUTH_OIDC_CLIENT_ASSERTION_AUDIENCE;
    this.clientId = serverConfig.AUTH_OIDC_CLIENT_ID;
    this.discoveryCacheTtlMs = 1000 * serverConfig.AUTH_OIDC_DISCOVERY_CACHE_TTL_SECONDS;
    this.encryptionPrivateKey = serverConfig.AUTH_OIDC_ENCRYPTION_PRIVATE_KEY;
    this.httpProxyUrl = serverConfig.HTTP_PROXY_URL;
    this.issuer = new URL(serverConfig.AUTH_OIDC_ISSUER_URL);
    this.privateKey = serverConfig.AUTH_JWT_PRIVATE_KEY;
    this.privateKeyId = serverConfig.AUTH_OIDC_PRIVATE_KEY_ID;
    this.redirectUri = serverConfig.AUTH_OIDC_REDIRECT_URI;
    this.scope = serverConfig.AUTH_OIDC_SCOPE;
  }
}
