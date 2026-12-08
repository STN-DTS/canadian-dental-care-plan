import type { Redacted } from 'effect';
import { inject, injectable } from 'inversify';

import type { AuthProviderConfig } from '~/.server/auth/auth-provider-config-schema';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants/types-constant';
import { throwAppError } from '~/.server/utils/error-utils';
import { ErrorCodes } from '~/errors/error-codes';

type IsamsAuthServiceConfig_ServerConfig = Pick<ServerConfig, 'HTTP_PROXY_URL'> & AuthProviderConfig;

/**
 * Settings for the iSAMS authentication service, read from the validated server config.
 */
@injectable()
export class IsamsAuthServiceConfig {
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

  constructor(@inject(TYPES.ServerConfig) serverConfig: IsamsAuthServiceConfig_ServerConfig) {
    if (serverConfig.AUTH_PROVIDER !== 'isams') {
      throwAppError('iSAMS auth service requires AUTH_PROVIDER=isams.', ErrorCodes.PLT_CONFIG_AUTH_PROVIDER_INVALID);
    }

    this.clientAssertionAudience = serverConfig.AUTH_ISAMS_CLIENT_ASSERTION_AUDIENCE;
    this.clientId = serverConfig.AUTH_ISAMS_CLIENT_ID;
    this.discoveryCacheTtlMs = 1000 * serverConfig.AUTH_ISAMS_DISCOVERY_CACHE_TTL_SECONDS;
    this.encryptionPrivateKey = serverConfig.AUTH_ISAMS_ENCRYPTION_PRIVATE_KEY;
    this.httpProxyUrl = serverConfig.HTTP_PROXY_URL;
    this.issuer = new URL(serverConfig.AUTH_ISAMS_ISSUER_URL);
    this.privateKey = serverConfig.AUTH_JWT_PRIVATE_KEY;
    this.privateKeyId = serverConfig.AUTH_ISAMS_PRIVATE_KEY_ID;
    this.redirectUri = serverConfig.AUTH_ISAMS_REDIRECT_URI;
    this.scope = serverConfig.AUTH_ISAMS_SCOPE;
  }
}
