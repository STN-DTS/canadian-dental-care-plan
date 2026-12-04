import { Redacted } from 'effect';
import { inject, injectable } from 'inversify';
import { subtle } from 'node:crypto';

import { getOrSet } from '~/.server/caching/cache';
import type { GlobalCache } from '~/.server/caching/cache';
import type { CacheFactory } from '~/.server/caching/cache-factory';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import type { FetchFn, HttpClient } from '~/.server/http/http-client';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { Traced } from '~/.server/observability/decorator';
import { generateCryptoKey, generateJwkId } from '~/.server/utils/crypto-utils';
import { throwAppError } from '~/.server/utils/error-utils';
import type { ClientMetadata, IdToken, UserinfoToken } from '~/.server/utils/raoidc-utils';
import * as raoidcUtils from '~/.server/utils/raoidc-utils';
import { ErrorCodes } from '~/errors/error-codes';
import { expandTemplate } from '~/utils/string-utils';

export interface RaoidcService {
  /**
   * Generates an OIDC signin request.
   *
   * @param redirectUri - The URI to redirect the user to after successful authentication.
   * @returns A promise resolving to a `SigninRequest` containing the authentication URL, code verifier, and state.
   */
  generateSigninRequest(redirectUri: string): Promise<SigninRequest>;

  /**
   * Generates an OIDC signout request.
   *
   * @param args - Parameters for the signout request.
   * @returns A URL string to redirect the user for signing out.
   */
  generateSignoutRequest(args: GenerateSignoutRequestArgs): string;

  /**
   * Handles the OIDC callback request.
   *
   * @param args - Parameters for handling the callback.
   * @returns A promise resolving to an object containing the access token, ID token, and user info token.
   */
  handleCallback(args: HandleCallbackArgs): Promise<HandleCallbackResult>;
}

/**
 * Parameters for generating an OIDC signout request.
 */
interface GenerateSignoutRequestArgs {
  /** The session ID to be terminated. */
  sessionId: string;
  /** The locale for the signout request. */
  locale: AppLocale;
}

/**
 * Parameters for handling the OIDC callback request.
 */
interface HandleCallbackArgs {
  /** The HTTP request URL containing the callback data. */
  requestUrl: URL;
  /** The code verifier used in the initial signin request. */
  codeVerifier: string;
  /** The expected nonce to validate against the ID token nonce claim. */
  expectedNonce: string;
  /** The expected state to validate against the callback state parameter. */
  expectedState: string;
  /** The URI to redirect the user to after handling the callback. */
  redirectUri: string;
}

/**
 * Result of handling the OIDC callback request.
 */
interface HandleCallbackResult {
  /** The access token issued by the OIDC provider. */
  accessToken: string;
  /** The ID token issued by the OIDC provider. */
  idToken: IdToken;
  /** The user information token. */
  userInfoToken: UserinfoToken;
}

/**
 * Details of a signin request.
 */
interface SigninRequest {
  /** The URL to initiate the signin process. */
  authUrl: URL;
  /** The code verifier for the PKCE flow. */
  codeVerifier: string;
  /** The nonce bound to the authorization request and expected in the ID token. */
  nonce: string;
  /** The state to maintain session consistency. */
  state: string;
}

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
export class DefaultRaoidcService implements RaoidcService {
  private readonly log: Logger;
  private readonly serverConfig: Pick<ServerConfig, 'AUTH_RAOIDC_BASE_URL' | 'AUTH_RAOIDC_CLIENT_ID' | 'AUTH_RAOIDC_METADATA_CACHE_TTL_SECONDS' | 'AUTH_JWT_PRIVATE_KEY' | 'AUTH_LOGOUT_REDIRECT_URL' | 'HTTP_PROXY_URL'>;
  private readonly fetchFn: FetchFn;
  private readonly metadataCache: GlobalCache;

  constructor(
    @inject(TYPES.ServerConfig) serverConfig: Pick<ServerConfig, 'AUTH_RAOIDC_BASE_URL' | 'AUTH_RAOIDC_CLIENT_ID' | 'AUTH_RAOIDC_METADATA_CACHE_TTL_SECONDS' | 'AUTH_JWT_PRIVATE_KEY' | 'AUTH_LOGOUT_REDIRECT_URL' | 'HTTP_PROXY_URL'>,
    @inject(TYPES.HttpClient) httpClient: HttpClient,
    @inject(TYPES.CacheFactory) cacheFactory: CacheFactory,
  ) {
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
    const nonce = raoidcUtils.generateRandomNonce();
    const state = raoidcUtils.generateRandomState();
    const { serverMetadata } = await this.fetchServerMetadata(AUTH_RAOIDC_BASE_URL);
    const authUrl = raoidcUtils.generateAuthorizationRequest(serverMetadata.authorization_endpoint, clientId, codeChallenge, redirectUri, scope, state, nonce);

    return { authUrl, codeVerifier, nonce, state };
  }

  @Traced()
  generateSignoutRequest({ sessionId, locale }: GenerateSignoutRequestArgs): string {
    this.log.debug('Generating OIDC signout request');
    const { AUTH_LOGOUT_REDIRECT_URL, AUTH_RAOIDC_CLIENT_ID } = this.serverConfig;
    return expandTemplate(AUTH_LOGOUT_REDIRECT_URL, { clientId: AUTH_RAOIDC_CLIENT_ID, sharedSessionId: sessionId, uiLocales: locale });
  }

  @Traced()
  async handleCallback({ requestUrl, codeVerifier, expectedNonce, expectedState, redirectUri }: HandleCallbackArgs): Promise<HandleCallbackResult> {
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

    if (idToken.nonce !== expectedNonce) {
      throwAppError('Callback ID token nonce differs from expected nonce.', ErrorCodes.AUTH_OIDC_CALLBACK_NONCE_MISMATCH);
    }

    const userInfoToken = await raoidcUtils.fetchUserInfo(serverMetadata, jwkSet, accessToken, client, this.fetchFn);

    return { accessToken, idToken, userInfoToken };
  }

  private async fetchServerMetadata(authServerUrl: string): ReturnType<typeof raoidcUtils.fetchServerMetadata> {
    return await getOrSet(this.metadataCache, {
      key: authServerUrl,
      ttl: 1000 * this.serverConfig.AUTH_RAOIDC_METADATA_CACHE_TTL_SECONDS,
      factory: async () => await raoidcUtils.fetchServerMetadata(authServerUrl, this.fetchFn),
    });
  }
}
