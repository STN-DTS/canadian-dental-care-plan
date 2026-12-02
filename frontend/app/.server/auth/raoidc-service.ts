import { Redacted } from 'effect';
import { inject, injectable } from 'inversify';
import { subtle } from 'node:crypto';

import type { AuthProviderConfig, RaoidcAuthProviderConfig } from '~/.server/auth/auth-provider-config-schema';
import { usesRaoidc } from '~/.server/auth/auth-provider-config-schema';
import type { AuthService, GenerateSignoutRequestArgs, HandleCallbackArgs, HandleCallbackResult, SigninRequest } from '~/.server/auth/auth-service';
import { cacheKey, getOrSet } from '~/.server/caching/cache';
import type { GlobalCache } from '~/.server/caching/cache';
import type { CacheFactory } from '~/.server/caching/cache-factory';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import type { FetchFn, HttpClient } from '~/.server/http';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { Traced } from '~/.server/observability/decorator';
import { generateCryptoKey, generateJwkId } from '~/.server/utils/crypto-utils';
import { throwAppError } from '~/.server/utils/error-utils';
import type { ClientMetadata } from '~/.server/utils/raoidc-utils';
import * as raoidcUtils from '~/.server/utils/raoidc-utils';
import { ErrorCodes } from '~/errors/error-codes';
import { expandTemplate } from '~/utils/string-utils';

/** Server config used by the RAOIDC service. It is bound only for `AUTH_PROVIDER=raoidc` or `mock`. */
export type DefaultRaoidcService_ServerConfig = Pick<ServerConfig, 'AUTH_RAOIDC_METADATA_CACHE_TTL_SECONDS' | 'AUTH_JWT_PRIVATE_KEY' | 'AUTH_LOGOUT_REDIRECT_URL' | 'HTTP_PROXY_URL'> & AuthProviderConfig;

/**
 * The RAOIDC Service is responsible for all RAOIDC interactions in the
 * application.
 *
 * If an HTTP proxy is configured (via the HTTP_PROXY_URL environment
 * variable), the service will make all RAOIDC calls with a custom fetch()
 * function that uses that HTTP proxy. This is most commonly used during
 * development, when the nonprod RAOIDC instance is not accessible outside of
 * the ESDC network.
 */
@injectable()
export class DefaultRaoidcService implements AuthService {
  private readonly log: Logger;
  private readonly serverConfig: DefaultRaoidcService_ServerConfig & RaoidcAuthProviderConfig;
  private readonly fetchFn: FetchFn;
  private readonly metadataCache: GlobalCache;

  constructor(@inject(TYPES.ServerConfig) serverConfig: DefaultRaoidcService_ServerConfig, @inject(TYPES.HttpClient) httpClient: HttpClient, @inject(TYPES.CacheFactory) cacheFactory: CacheFactory) {
    if (!usesRaoidc(serverConfig)) {
      throwAppError('RAOIDC service requires AUTH_PROVIDER=raoidc or mock.', ErrorCodes.PLT_CONFIG_AUTH_PROVIDER_INVALID);
    }

    this.log = createLogger('DefaultRaoidcService');
    this.metadataCache = cacheFactory.getGlobalCache('RAOIDC_SERVER_METADATA', { maxItems: 1, mode: 'shared' });
    this.serverConfig = serverConfig;
    this.fetchFn = httpClient.getFetchFn({ proxyUrl: serverConfig.HTTP_PROXY_URL });
  }

  @Traced()
  async generateSigninRequest(redirectUri: string): Promise<SigninRequest> {
    this.log.debug('Generating OIDC signin request');
    const { AUTH_RAOIDC_BASE_URL } = this.serverConfig;

    const { codeChallenge, codeVerifier } = raoidcUtils.generateCodeChallenge();
    const clientId = this.serverConfig.AUTH_RAOIDC_CLIENT_ID;
    const scope = 'openid profile';
    const state = raoidcUtils.generateRandomState();
    const { serverMetadata } = await this.fetchServerMetadata(AUTH_RAOIDC_BASE_URL);
    const authUrl = raoidcUtils.generateAuthorizationRequest(serverMetadata.authorization_endpoint, clientId, codeChallenge, redirectUri, scope, state);

    return { authUrl, codeVerifier, state };
  }

  @Traced()
  generateSignoutRequest({ sessionId, locale }: GenerateSignoutRequestArgs): string {
    this.log.debug('Generating OIDC signout request');
    const { AUTH_LOGOUT_REDIRECT_URL, AUTH_RAOIDC_CLIENT_ID } = this.serverConfig;
    return expandTemplate(AUTH_LOGOUT_REDIRECT_URL, { clientId: AUTH_RAOIDC_CLIENT_ID, sharedSessionId: sessionId, uiLocales: locale });
  }

  @Traced()
  async handleCallback({ requestUrl, codeVerifier, expectedState, redirectUri }: HandleCallbackArgs): Promise<HandleCallbackResult> {
    this.log.debug('Handling OIDC callback');
    const { AUTH_JWT_PRIVATE_KEY, AUTH_RAOIDC_BASE_URL, AUTH_RAOIDC_CLIENT_ID } = this.serverConfig;

    const { searchParams } = requestUrl;
    const authCode = searchParams.get('code');
    const error = searchParams.get('error');
    const state = searchParams.get('state');

    if (error) {
      throwAppError('Provider error parameter in callback.', ErrorCodes.AUTH_OIDC_CALLBACK_PROVIDER_ERROR);
    }

    if (!authCode) {
      throwAppError('Callback lacks authorization code.', ErrorCodes.AUTH_OIDC_CALLBACK_CODE_MISSING);
    }

    if (state !== expectedState) {
      throwAppError('Callback state differs from expected state.', ErrorCodes.AUTH_OIDC_CALLBACK_STATE_MISMATCH);
    }

    const privateDecryptionKey = await generateCryptoKey(Redacted.value(AUTH_JWT_PRIVATE_KEY), 'decrypt');
    const privateSigningKey = await generateCryptoKey(Redacted.value(AUTH_JWT_PRIVATE_KEY), 'sign');
    const privateKeyId = generateJwkId(await subtle.exportKey('jwk', privateSigningKey));

    const client: ClientMetadata = {
      clientId: AUTH_RAOIDC_CLIENT_ID,
      privateDecryptionKey: privateDecryptionKey,
      privateSigningKey: privateSigningKey,
      privateKeyId: privateKeyId,
    };

    const { jwkSet, serverMetadata } = await this.fetchServerMetadata(AUTH_RAOIDC_BASE_URL);
    const { accessToken, idToken } = await raoidcUtils.fetchAccessToken(serverMetadata, jwkSet, authCode, client, codeVerifier, redirectUri, this.fetchFn);
    const userInfoToken = await raoidcUtils.fetchUserInfo(serverMetadata.userinfo_endpoint, jwkSet, accessToken, client, this.fetchFn);

    return { outcome: 'authenticated', accessToken, idToken, userInfoToken };
  }

  private async fetchServerMetadata(authServerUrl: string): ReturnType<typeof raoidcUtils.fetchServerMetadata> {
    return await getOrSet(this.metadataCache, {
      key: cacheKey([authServerUrl]),
      ttl: 1000 * this.serverConfig.AUTH_RAOIDC_METADATA_CACHE_TTL_SECONDS,
      factory: async () => await raoidcUtils.fetchServerMetadata(authServerUrl, this.fetchFn),
    });
  }
}
