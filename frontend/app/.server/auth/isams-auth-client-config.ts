import type { Redacted } from 'effect';
import { inject, injectable } from 'inversify';

import type { AuthProviderConfig } from '~/.server/auth/auth-provider-config-schema';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants/types-constant';
import { throwAppError } from '~/.server/utils/error-utils';
import { ErrorCodes } from '~/errors/error-codes';

type IsamsAuthClientConfig_ServerConfig = Pick<ServerConfig, 'HTTP_PROXY_URL'> & AuthProviderConfig;

/**
 * Settings for the iSAMS authentication service, read from the validated server config.
 */
@injectable()
export class IsamsAuthClientConfig {
  readonly clientAssertionAudience: 'token-endpoint' | 'issuer';
  readonly clientId: string;
  readonly clockToleranceSeconds: number;
  readonly discoveryCacheTtlMs: number;
  readonly encryptionPrivateKey: Redacted.Redacted<string>;
  readonly httpProxyUrl?: string;
  readonly issuer: URL;
  readonly maxAgeSeconds: number;
  readonly postLogoutRedirectUriEn: string;
  readonly postLogoutRedirectUriFr: string;
  readonly privateKey: Redacted.Redacted<string>;
  readonly requestTimeoutMs: number;
  readonly requestTimeoutSeconds: number;
  readonly scope: string;
  readonly sessionMaxLifetimeSeconds: number;
  readonly signingKeyId?: string;

  constructor(@inject(TYPES.ServerConfig) serverConfig: IsamsAuthClientConfig_ServerConfig) {
    if (serverConfig.AUTH_PROVIDER !== 'isams') {
      throwAppError('iSAMS auth service requires AUTH_PROVIDER=isams.', ErrorCodes.PLT_CONFIG_AUTH_PROVIDER_INVALID);
    }

    this.clientAssertionAudience = serverConfig.AUTH_ISAMS_CLIENT_ASSERTION_AUDIENCE;
    this.clientId = serverConfig.AUTH_ISAMS_CLIENT_ID;
    this.clockToleranceSeconds = serverConfig.AUTH_ISAMS_CLOCK_TOLERANCE_SECONDS;
    this.discoveryCacheTtlMs = 1000 * serverConfig.AUTH_ISAMS_DISCOVERY_CACHE_TTL_SECONDS;
    this.encryptionPrivateKey = serverConfig.AUTH_ISAMS_ENCRYPTION_PRIVATE_KEY;
    this.httpProxyUrl = serverConfig.HTTP_PROXY_URL;
    this.issuer = new URL(serverConfig.AUTH_ISAMS_ISSUER_URL);
    this.maxAgeSeconds = serverConfig.AUTH_ISAMS_MAX_AGE_SECONDS;
    this.postLogoutRedirectUriEn = serverConfig.AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_EN;
    this.postLogoutRedirectUriFr = serverConfig.AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_FR;
    this.privateKey = serverConfig.AUTH_JWT_PRIVATE_KEY;
    this.requestTimeoutSeconds = serverConfig.AUTH_ISAMS_REQUEST_TIMEOUT_SECONDS;
    this.requestTimeoutMs = 1000 * serverConfig.AUTH_ISAMS_REQUEST_TIMEOUT_SECONDS;
    this.scope = serverConfig.AUTH_ISAMS_SCOPE;
    this.sessionMaxLifetimeSeconds = serverConfig.AUTH_ISAMS_SESSION_MAX_LIFETIME_SECONDS;
    this.signingKeyId = serverConfig.AUTH_ISAMS_SIGNING_KEY_ID;
  }
}
