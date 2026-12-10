import type { Redacted } from 'effect';
import { inject, injectable } from 'inversify';

import type { AuthProviderConfig } from '~/.server/auth/auth-provider-config-schema';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants/types-constant';
import { throwAppError } from '~/.server/utils/error-utils';
import { ErrorCodes } from '~/errors/error-codes';

type RaoidcAuthClientConfig_ServerConfig = Pick<ServerConfig, 'AUTH_JWT_PUBLIC_KEY' | 'HTTP_PROXY_URL'> & AuthProviderConfig;

/**
 * Settings for the RAOIDC sign-in service, read from the validated server config.
 */
@injectable()
export class RaoidcAuthClientConfig {
  readonly baseUrl: string;
  readonly clientId: string;
  readonly httpProxyUrl?: string;
  readonly logoutRedirectUrl: string;
  readonly metadataCacheTtlMs: number;
  readonly privateKey: Redacted.Redacted<string>;
  readonly publicKey: string;

  constructor(@inject(TYPES.ServerConfig) serverConfig: RaoidcAuthClientConfig_ServerConfig) {
    if (serverConfig.AUTH_PROVIDER !== 'raoidc') {
      throwAppError('RAOIDC service requires AUTH_PROVIDER=raoidc.', ErrorCodes.PLT_CONFIG_AUTH_PROVIDER_INVALID);
    }

    this.baseUrl = serverConfig.AUTH_RAOIDC_BASE_URL;
    this.clientId = serverConfig.AUTH_RAOIDC_CLIENT_ID;
    this.httpProxyUrl = serverConfig.HTTP_PROXY_URL;
    this.logoutRedirectUrl = serverConfig.AUTH_LOGOUT_REDIRECT_URL;
    this.metadataCacheTtlMs = 1000 * serverConfig.AUTH_RAOIDC_METADATA_CACHE_TTL_SECONDS;
    this.privateKey = serverConfig.AUTH_JWT_PRIVATE_KEY;
    this.publicKey = serverConfig.AUTH_JWT_PUBLIC_KEY;
  }
}
