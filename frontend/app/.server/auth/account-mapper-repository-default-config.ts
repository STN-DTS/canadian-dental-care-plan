import type { Redacted } from 'effect';
import { inject, injectable } from 'inversify';

import type { AuthProviderConfig } from '~/.server/auth/auth-provider-config-schema';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants/types-constant';
import { throwAppError } from '~/.server/utils/error-utils';
import { buildEndpointUrl } from '~/.server/utils/url-utils';
import { ErrorCodes } from '~/errors/error-codes';

export type AccountMapperRepositoryDefaultConfigServerConfig = Pick<ServerConfig, 'HTTP_PROXY_URL'> & AuthProviderConfig;

/**
 * Settings for the default AccountMapper HTTP repository, read from the validated server config.
 * Only bound when `AUTH_PROVIDER=isams` and `INTEROP_ACCOUNT_MAPPER_PROVIDER=default`.
 */
@injectable()
export class AccountMapperRepositoryDefaultConfig {
  /** HTTPS base URI for the AccountMapper API (including any APIM path prefix). */
  readonly baseUri: URL;
  /** Optional outbound HTTP proxy URL. */
  readonly httpProxyUrl?: string;
  /** Optional redacted APIM subscription key (`Ocp-Apim-Subscription-Key`). */
  readonly subscriptionKey?: Redacted.Redacted<string>;
  /** Configured Service Provider userinfo pathname (default: `/api/v1/sp/userinfo`). */
  readonly userInfoPathname: string;
  /** Full resolved endpoint URL for `GET /api/v1/sp/userinfo`. */
  readonly userInfoUrl: string;

  constructor(@inject(TYPES.ServerConfig) serverConfig: AccountMapperRepositoryDefaultConfigServerConfig) {
    if (serverConfig.AUTH_PROVIDER !== 'isams' || serverConfig.INTEROP_ACCOUNT_MAPPER_PROVIDER !== 'default' || !serverConfig.INTEROP_ACCOUNT_MAPPER_BASE_URI) {
      throwAppError('AccountMapper repository requires AUTH_PROVIDER=isams, INTEROP_ACCOUNT_MAPPER_PROVIDER=default, and INTEROP_ACCOUNT_MAPPER_BASE_URI.', ErrorCodes.PLT_CONFIG_AUTH_PROVIDER_INVALID);
    }

    this.baseUri = new URL(serverConfig.INTEROP_ACCOUNT_MAPPER_BASE_URI);
    this.httpProxyUrl = serverConfig.HTTP_PROXY_URL;
    this.subscriptionKey = serverConfig.INTEROP_ACCOUNT_MAPPER_SUBSCRIPTION_KEY;
    this.userInfoPathname = serverConfig.INTEROP_ACCOUNT_MAPPER_USERINFO_PATHNAME;
    this.userInfoUrl = buildEndpointUrl(serverConfig.INTEROP_ACCOUNT_MAPPER_BASE_URI, serverConfig.INTEROP_ACCOUNT_MAPPER_USERINFO_PATHNAME);
  }
}
