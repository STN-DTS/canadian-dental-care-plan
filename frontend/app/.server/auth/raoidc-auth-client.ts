import { Redacted, Result } from 'effect';
import { inject, injectable } from 'inversify';
import { subtle } from 'node:crypto';

import { BackchannelLogoutUnsupportedError, RefreshSessionUnsupportedError } from '~/.server/auth/auth-client';
import type {
  AuthClient,
  GenerateSignoutRequestArgs,
  HandleCallbackArgs,
  HandleCallbackResult,
  PublicJwks,
  RefreshSessionArgs,
  RefreshSessionError,
  RefreshedSessionResult,
  SigninRequest,
  VerifiedBackchannelLogoutToken,
  VerifyBackchannelLogoutTokenError,
} from '~/.server/auth/auth-client';
import type { RaoidcAuthClientConfig } from '~/.server/auth/raoidc-auth-client-config';
import { cacheKey, getOrSet } from '~/.server/caching/cache';
import type { GlobalCache } from '~/.server/caching/cache';
import type { CacheFactory } from '~/.server/caching/cache-factory';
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
export class RaoidcAuthClient implements AuthClient {
  private readonly log: Logger;
  private readonly config: RaoidcAuthClientConfig;
  private readonly fetchFn: FetchFn;
  private readonly metadataCache: GlobalCache;

  constructor(@inject(TYPES.RaoidcAuthClientConfig) config: RaoidcAuthClientConfig, @inject(TYPES.HttpClient) httpClient: HttpClient, @inject(TYPES.CacheFactory) cacheFactory: CacheFactory) {
    this.log = createLogger('RaoidcAuthClient');
    this.metadataCache = cacheFactory.getGlobalCache('RAOIDC_SERVER_METADATA', { maxItems: 1, mode: 'shared' });
    this.config = config;
    this.fetchFn = httpClient.getFetchFn({ proxyUrl: config.httpProxyUrl });
  }

  @Traced()
  async generateSigninRequest(redirectUri: string): Promise<SigninRequest> {
    this.log.debug('Generating OIDC signin request');
    const { baseUrl, clientId } = this.config;

    const { codeChallenge, codeVerifier } = raoidcUtils.generateCodeChallenge();
    const scope = 'openid profile';
    const nonce = raoidcUtils.generateRandomNonce();
    const state = raoidcUtils.generateRandomState();
    const { serverMetadata } = await this.fetchServerMetadata(baseUrl);
    const authUrl = raoidcUtils.generateAuthorizationRequest(serverMetadata.authorization_endpoint, clientId, codeChallenge, redirectUri, scope, state, nonce);

    return { authUrl, codeVerifier, state, nonce };
  }

  @Traced()
  async generateSignoutRequest(args: GenerateSignoutRequestArgs): Promise<string> {
    if (args.provider !== 'raoidc') {
      throwAppError('RAOIDC auth client requires provider=raoidc for sign-out.', ErrorCodes.PLT_CONFIG_AUTH_PROVIDER_INVALID);
    }

    this.log.debug('Generating OIDC signout request');
    const { clientId, logoutRedirectUrl } = this.config;
    return await Promise.resolve(expandTemplate(logoutRedirectUrl, { clientId, sharedSessionId: args.sessionId, uiLocales: args.locale }));
  }

  @Traced()
  async getJwks(): Promise<PublicJwks> {
    const jwk = await subtle.exportKey('jwk', await generateCryptoKey(this.config.publicKey, 'encrypt'));
    return { keys: [{ ...jwk, kid: generateJwkId(jwk) }] };
  }

  @Traced()
  async verifyBackchannelLogoutToken(_logoutToken: string): Promise<Result.Result<VerifiedBackchannelLogoutToken, VerifyBackchannelLogoutTokenError>> {
    return await Promise.resolve(Result.fail(new BackchannelLogoutUnsupportedError()));
  }

  @Traced()
  async refreshSession(_args: RefreshSessionArgs): Promise<Result.Result<RefreshedSessionResult, RefreshSessionError>> {
    return await Promise.resolve(Result.fail(new RefreshSessionUnsupportedError()));
  }

  @Traced()
  async handleCallback({ requestUrl, codeVerifier, expectedNonce, expectedState, redirectUri }: HandleCallbackArgs): Promise<HandleCallbackResult> {
    this.log.debug('Handling OIDC callback');
    const { baseUrl, clientId, privateKey } = this.config;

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

    const privateDecryptionKey = await generateCryptoKey(Redacted.value(privateKey), 'decrypt');
    const privateSigningKey = await generateCryptoKey(Redacted.value(privateKey), 'sign');
    const privateKeyId = generateJwkId(await subtle.exportKey('jwk', privateSigningKey));

    const client: ClientMetadata = {
      clientId,
      privateDecryptionKey: privateDecryptionKey,
      privateSigningKey: privateSigningKey,
      privateKeyId: privateKeyId,
    };

    const { jwkSet, serverMetadata } = await this.fetchServerMetadata(baseUrl);
    const { accessToken, idToken } = await raoidcUtils.fetchAccessToken(serverMetadata, jwkSet, authCode, client, codeVerifier, redirectUri, this.fetchFn);

    if (idToken.nonce !== expectedNonce) {
      throwAppError('Callback ID token nonce differs from expected nonce.', ErrorCodes.AUTH_OIDC_CALLBACK_NONCE_MISMATCH);
    }

    const userInfoToken = await raoidcUtils.fetchUserInfo(serverMetadata.userinfo_endpoint, jwkSet, accessToken, client, this.fetchFn);

    return { outcome: 'authenticated', provider: 'raoidc', accessToken, idToken, userInfoToken };
  }

  private async fetchServerMetadata(authServerUrl: string): ReturnType<typeof raoidcUtils.fetchServerMetadata> {
    return await getOrSet(this.metadataCache, {
      key: cacheKey([authServerUrl]),
      ttl: this.config.metadataCacheTtlMs,
      factory: async () => await raoidcUtils.fetchServerMetadata(authServerUrl, this.fetchFn),
    });
  }
}
