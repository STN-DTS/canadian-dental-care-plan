import { ATTR_ERROR_TYPE } from '@opentelemetry/semantic-conventions';
import { Redacted, Result } from 'effect';
import { inject, injectable } from 'inversify';
import { calculateJwkThumbprint, createLocalJWKSet, errors as joseErrors } from 'jose';
import type { JSONWebKeySet, JWTVerifyGetKey, LocalJWKSet } from 'jose';
import { createPublicKey } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import {
  ClientError,
  PrivateKeyJwt,
  ResponseBodyError,
  WWWAuthenticateChallengeError,
  authorizationCodeGrant,
  buildAuthorizationUrl,
  buildEndSessionUrl,
  calculatePKCECodeChallenge,
  clockTolerance,
  customFetch,
  discovery,
  enableNonRepudiationChecks,
  modifyAssertion,
  randomNonce,
  randomPKCECodeVerifier,
  randomState,
  refreshTokenGrant,
} from 'openid-client';
import type { Configuration, CustomFetch } from 'openid-client';

import { InvalidLogoutTokenError, LogoutTokenVerificationFailedError, RefreshTokenFailedError, RefreshTokenInvalidGrantError } from '~/.server/auth/auth-client';
import type {
  AuthClient,
  GenerateSigninRequestOptions,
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
import { OIDC_CALLBACK_PATHNAME, isValidIsamsRedirectUri, isValidSsoCorrelationId } from '~/.server/auth/auth-provider-config-utils';
import type { IsamsAuthClientConfig } from '~/.server/auth/isams-auth-client-config';
import { decryptAndParseIsamsUserInfo } from '~/.server/auth/isams-userinfo';
import { hasIloa2VerifiedClaims } from '~/.server/auth/isams-userinfo-schema';
import type { IsamsUserInfoClaims } from '~/.server/auth/isams-userinfo-schema';
import {
  OAUTH_ERROR_CODES,
  appErrorReason,
  classifyOidcTokenRequestError,
  createOidcCustomFetch,
  isHttpsEndpoint,
  isOidcTokenValidationError,
  isTimeoutError,
  libraryErrorType,
  oidcCallbackInvalidError,
  oidcConnectivityError,
  oidcDiscoveryError,
  oidcProviderError,
  oidcTokenResponseInvalidError,
  oidcUserInfoFetchError,
  oidcUserInfoInvalidError,
  parseBearerError,
} from '~/.server/auth/oidc-client-errors';
import { isWellFormedCompactJws, verifyOidcLogoutToken } from '~/.server/auth/oidc-logout-token';
import type { CacheFactory } from '~/.server/caching/cache-factory';
import type { LocalCache } from '~/.server/caching/local-cache';
import { TYPES } from '~/.server/constants';
import type { HttpClient } from '~/.server/http/http-client';
import { createLogger } from '~/.server/logging';
import { Traced } from '~/.server/observability/decorator';
import { parsePrivateKey } from '~/.server/utils/crypto-utils';
import { throwAppError } from '~/.server/utils/error-utils';
import { HttpStatusCodes } from '~/constants/http-status-codes';
import { isAppError } from '~/errors/app-error';
import { ErrorCodes } from '~/errors/error-codes';

const log = createLogger('IsamsAuthClient');

type DiscoveredConfiguration = { configuration: Configuration; userinfoEndpoint: string };

/**
 * Extended iSAMS callback result exposing decrypted UserInfo details alongside the provider-neutral contract.
 */
export interface IsamsAuthenticatedCallbackResult extends HandleCallbackResult {
  readonly accessToken: string;
  readonly hasVerifiedClaims: boolean;
  readonly idTokenRaw: string;
  readonly issuer: string;
  readonly userInfo: IsamsUserInfoClaims;
  readonly userInfoVerified: boolean;
}

const JWKS_REFRESH_COOLDOWN_MS = 30_000;
const TRANSIENT_OAUTH_ERROR_CODES: ReadonlySet<string> = new Set(['server_error', 'temporarily_unavailable']);

/**
 * iSAMS OIDC authentication client: authorization code flow with PKCE (S256), `private_key_jwt` (RS256) client
 * authentication (`-sig`), encrypted `/oauth2/userinfo` JWE decryption (`-enc`), RP-initiated logout,
 * back-channel logout `logout_token` verification, and rotating refresh token exchange.
 */
@injectable()
export class IsamsAuthClient implements AuthClient {
  readonly callbackPathname = OIDC_CALLBACK_PATHNAME;
  private readonly config: IsamsAuthClientConfig;
  private readonly httpClient: HttpClient;
  private readonly fetch: CustomFetch;
  private readonly discoveryCache: LocalCache<DiscoveredConfiguration>;
  private readonly jwksCache: LocalCache<LocalJWKSet>;
  private lastJwksFetchAtMs = 0;
  private signingKey?: Promise<CryptoKey>;
  private encryptionKey?: KeyObject;

  constructor(@inject(TYPES.IsamsAuthClientConfig) config: IsamsAuthClientConfig, @inject(TYPES.HttpClient) httpClient: HttpClient, @inject(TYPES.CacheFactory) cacheFactory: CacheFactory) {
    this.config = config;
    this.httpClient = httpClient;
    this.fetch = createOidcCustomFetch(httpClient, config.httpProxyUrl);
    this.discoveryCache = cacheFactory.createLocalCache({ maxItems: 1, ttl: config.discoveryCacheTtlMs });
    this.jwksCache = cacheFactory.createLocalCache({ maxItems: 1, ttl: config.discoveryCacheTtlMs });
  }

  @Traced()
  async generateSigninRequest(redirectUri: string, options?: GenerateSigninRequestOptions): Promise<SigninRequest> {
    log.debug('Generating OIDC connectivity sign-in request');
    this.assertValidRedirectUri(redirectUri);
    const { configuration } = await this.getConfiguration();

    const state = randomState();
    const nonce = randomNonce();
    const codeVerifier = randomPKCECodeVerifier();
    const codeChallenge = await calculatePKCECodeChallenge(codeVerifier);
    const maxAge = options?.omitMaxAge ? undefined : this.config.maxAgeSeconds;
    const claims = buildUserInfoClaimsParameter(this.config.scope);
    let authUrl: URL;

    try {
      authUrl = buildAuthorizationUrl(configuration, {
        redirect_uri: redirectUri,
        scope: this.config.scope,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        state,
        nonce,
        ...(claims ? { claims } : {}),
        ...(maxAge !== undefined ? { max_age: String(maxAge) } : {}),
      });
    } catch (error) {
      // A missing or non-HTTPS authorization_endpoint in the discovered metadata.
      await this.discoveryCache.clear();
      throw oidcDiscoveryError(log, libraryErrorType(error));
    }

    return { authUrl, codeVerifier, ...(maxAge !== undefined && { maxAge }), state, nonce };
  }

  /**
   * Builds an RP-initiated logout URL against the discovered `end_session_endpoint`,
   * sending `id_token_hint` (when available) and the locale-specific intermediary SLO URI
   * (`post_logout_redirect_uri`, encoded once by query serialization).
   */
  @Traced()
  async generateSignoutRequest({ idTokenRaw, locale }: GenerateSignoutRequestArgs): Promise<string> {
    log.debug('Generating iSAMS RP-initiated sign-out request');
    const { configuration } = await this.getConfiguration();

    try {
      assertHttpsDiscoveryEndpoint(configuration.serverMetadata().end_session_endpoint, 'end_session_endpoint');

      return buildEndSessionUrl(configuration, {
        post_logout_redirect_uri: locale === 'fr' ? this.config.postLogoutRedirectUriFr : this.config.postLogoutRedirectUriEn,
        ...(idTokenRaw ? { id_token_hint: idTokenRaw } : {}),
      }).href;
    } catch (error) {
      await this.discoveryCache.clear();
      throw isAppError(error) ? error : oidcDiscoveryError(log, libraryErrorType(error));
    }
  }

  /**
   * Returns the public signing (`-sig`) and encryption (`-enc`) RSA JWKs derived strictly from
   * public key coordinates, ensuring private key parameters are never exposed.
   */
  @Traced()
  async getJwks(): Promise<PublicJwks> {
    const signingJwk = exportPublicRsaJwk(parsePrivateKey(Redacted.value(this.config.privateKey)));
    const encryptionJwk = exportPublicRsaJwk(this.getEncryptionKey());
    const [signingKeyId, encryptionKeyId] = await Promise.all([this.getSigningKeyId(signingJwk), calculateJwkThumbprint(encryptionJwk, 'sha256')]);

    return {
      keys: [
        { ...signingJwk, kid: signingKeyId, use: 'sig', alg: 'RS256' },
        { ...encryptionJwk, kid: encryptionKeyId, use: 'enc', alg: 'RSA-OAEP-256' },
      ],
    };
  }

  /**
   * Verifies an OIDC Back-Channel Logout `logout_token` against the issuer's discovered JWKS.
   * Refreshes cached JWKS once on `ERR_JWKS_NO_MATCHING_KEY` (subject to a 30s cooldown) to
   * support zero-downtime IdP key rotation without enabling unauthenticated cache-busting.
   */
  @Traced()
  async verifyBackchannelLogoutToken(logoutToken: string): Promise<Result.Result<VerifiedBackchannelLogoutToken, VerifyBackchannelLogoutTokenError>> {
    if (!isWellFormedCompactJws(logoutToken)) {
      return Result.fail(new InvalidLogoutTokenError({ reason: 'logout_token_malformed' }));
    }

    try {
      const { configuration } = await this.getConfiguration();
      const metadata = configuration.serverMetadata();
      const result = await verifyOidcLogoutToken({
        logoutToken,
        jwks: this.createJwksKeyResolver(metadata.jwks_uri),
        expectedIssuer: metadata.issuer,
        expectedAudience: this.config.clientId,
        clockToleranceSeconds: this.config.clockToleranceSeconds,
      });

      return Result.isFailure(result) ? Result.fail(new InvalidLogoutTokenError({ reason: result.failure })) : Result.succeed(result.success);
    } catch (error) {
      return Result.fail(new LogoutTokenVerificationFailedError({ reason: appErrorReason(error) }));
    }
  }

  /**
   * Exchanges a rotating refresh token (`grant_type=refresh_token`) using `private_key_jwt` (RS256),
   * enforcing subject match, exact `auth_time` equality on any returned ID token, and fatal vs. transient error classification.
   */
  @Traced()
  async refreshSession({ refreshToken, expectedSubject, expectedAuthTime }: RefreshSessionArgs): Promise<Result.Result<RefreshedSessionResult, RefreshSessionError>> {
    const rawRefreshToken = Redacted.value(refreshToken).trim();

    if (!rawRefreshToken) {
      return Result.fail(new RefreshTokenFailedError({ reason: 'refresh_token_missing', fatal: true }));
    }

    let tokens: Awaited<ReturnType<typeof refreshTokenGrant>>;

    try {
      const { configuration } = await this.getConfiguration();
      tokens = await refreshTokenGrant(configuration, rawRefreshToken);
    } catch (error) {
      return Result.fail(classifyRefreshTokenError(error));
    }

    const tokenReceivedAt = Temporal.Now.instant().epochMilliseconds;

    if (!tokens.access_token) {
      return Result.fail(new RefreshTokenFailedError({ reason: 'access_token_missing', fatal: true }));
    }

    const idTokenClaims = tokens.claims();
    let refreshedAuthTime: number | undefined;
    let idTokenExpiresAt: number | undefined;
    let refreshedSid: string | undefined;

    if (idTokenClaims !== undefined) {
      if (idTokenClaims.sub !== expectedSubject) {
        return Result.fail(new RefreshTokenFailedError({ reason: 'id_token_subject_mismatch', fatal: true }));
      }

      refreshedAuthTime = epochSecondsToMs(idTokenClaims.auth_time);

      if (refreshedAuthTime !== undefined && expectedAuthTime !== undefined && refreshedAuthTime !== expectedAuthTime) {
        return Result.fail(new RefreshTokenFailedError({ reason: 'id_token_auth_time_mismatch', fatal: true }));
      }

      if (refreshedAuthTime === undefined && expectedAuthTime !== undefined) {
        log.warn('Refreshed ID token omitted auth_time; preserving original auth_time');
      }

      idTokenExpiresAt = epochSecondsToMs(idTokenClaims.exp);
      refreshedSid = nonEmptyString(idTokenClaims.sid);
    }

    const accessTokenExpiresAt = computeAccessTokenExpiryMs({ expiresIn: tokens.expires_in, receivedAtMs: tokenReceivedAt });

    return Result.succeed({
      accessToken: tokens.access_token,
      ...(accessTokenExpiresAt !== undefined && { accessTokenExpiresAt }),
      ...(refreshedAuthTime !== undefined && { authTime: refreshedAuthTime }),
      ...(idTokenExpiresAt !== undefined && { idTokenExpiresAt }),
      ...(tokens.id_token ? { idTokenRaw: tokens.id_token } : {}),
      ...(tokens.refresh_token ? { refreshToken: tokens.refresh_token } : {}),
      ...(refreshedSid ? { sid: refreshedSid } : {}),
    });
  }

  @Traced()
  async handleCallback({ requestUrl, codeVerifier, expectedMaxAge, expectedState, expectedNonce, redirectUri }: HandleCallbackArgs): Promise<IsamsAuthenticatedCallbackResult> {
    log.debug('Handling OIDC connectivity callback');
    this.assertValidRedirectUri(redirectUri);
    const { searchParams } = requestUrl;

    if (!expectedNonce) {
      throw oidcCallbackInvalidError(log, 'nonce_missing');
    }

    if (expectedMaxAge !== undefined && (!Number.isInteger(expectedMaxAge) || expectedMaxAge <= 0)) {
      throw oidcCallbackInvalidError(log, 'max_age_invalid');
    }

    if (requestUrl.pathname !== new URL(redirectUri).pathname) {
      throw oidcCallbackInvalidError(log, 'unexpected_callback_path');
    }

    const states = searchParams.getAll('state');

    if (states.length !== 1 || !states[0]) {
      throw oidcCallbackInvalidError(log, 'state_missing_or_duplicated');
    }

    if (states[0] !== expectedState) {
      throwAppError('Authentication callback state does not match expected state', ErrorCodes.AUTH_OIDC_CALLBACK_STATE_MISMATCH, {
        httpStatusCode: HttpStatusCodes.BAD_REQUEST,
      });
    }

    if (searchParams.has('error')) {
      throw oidcProviderError(log, searchParams.get('error'));
    }

    const codes = searchParams.getAll('code');

    if (codes.length !== 1 || !codes[0]) {
      throw oidcCallbackInvalidError(log, 'authorization_code_missing_or_duplicated');
    }

    const { configuration, userinfoEndpoint } = await this.getConfiguration();

    // Rebuilt from the registered URI so the token request sends exactly the redirect_uri used at authorization.
    const currentUrl = new URL(redirectUri);
    currentUrl.search = requestUrl.search;

    let tokens: Awaited<ReturnType<typeof authorizationCodeGrant>>;

    try {
      tokens = await authorizationCodeGrant(configuration, currentUrl, {
        expectedNonce,
        expectedState,
        idTokenExpected: true,
        ...(expectedMaxAge !== undefined && { maxAge: expectedMaxAge }),
        pkceCodeVerifier: codeVerifier,
      });
    } catch (error) {
      throw classifyOidcTokenRequestError(log, error);
    }

    const tokenReceivedAt = Temporal.Now.instant().epochMilliseconds;
    const idTokenClaims = tokens.claims();
    const idTokenRaw = tokens.id_token;

    if (idTokenClaims === undefined || !idTokenRaw) {
      throw oidcTokenResponseInvalidError(log, 'id_token_missing');
    }

    const subject = nonEmptyString(idTokenClaims.sub);

    if (!subject) {
      throw oidcTokenResponseInvalidError(log, 'id_token_subject_missing');
    }

    if (!tokens.access_token) {
      throw oidcTokenResponseInvalidError(log, 'access_token_missing');
    }

    const metadata = configuration.serverMetadata();
    const userInfoClaims = await this.fetchAndDecryptUserInfo({
      userinfoEndpoint,
      metadata,
      accessToken: tokens.access_token,
      expectedSubject: subject,
    });
    const sid = nonEmptyString(idTokenClaims.sid);
    const accessTokenExpiresAt = computeAccessTokenExpiryMs({ expiresIn: tokens.expires_in, receivedAtMs: tokenReceivedAt });
    const authTime = epochSecondsToMs(idTokenClaims.auth_time);
    const idTokenExpiresAt = epochSecondsToMs(idTokenClaims.exp);
    const ssoCorrelationId = extractSsoCorrelationId({ idTokenValue: idTokenClaims.sso_correlation_id, userInfoValue: userInfoClaims.ssoCorrelationId });
    const hasVerifiedClaims = hasIloa2VerifiedClaims(userInfoClaims);

    if (!tokens.refresh_token) {
      log.warn('iSAMS token response omitted refresh_token');
    }

    log.info('iSAMS authentication and UserInfo decryption verified');
    return {
      accessToken: tokens.access_token,
      ...(accessTokenExpiresAt !== undefined && { accessTokenExpiresAt }),
      ...(authTime !== undefined && { authTime }),
      hasVerifiedClaims,
      idToken: {
        ...(sid ? { sid } : {}),
        sub: subject,
        ...(userInfoClaims.profile.locale ? { locale: userInfoClaims.profile.locale } : {}),
      },
      ...(idTokenExpiresAt !== undefined && { idTokenExpiresAt }),
      idTokenRaw,
      issuer: metadata.issuer,
      outcome: 'authenticated',
      ...(tokens.refresh_token ? { refreshToken: tokens.refresh_token } : {}),
      sessionMaxLifetimeSeconds: this.config.sessionMaxLifetimeSeconds,
      ...(ssoCorrelationId ? { ssoCorrelationId } : {}),
      userInfo: userInfoClaims,
      userInfoToken: {
        sub: subject,
        ...(userInfoClaims.profile.locale ? { locale: userInfoClaims.profile.locale } : {}),
        // Only use ILoA2-proofed verified_claims for birthdate, never self-asserted profile claims.
        ...(hasVerifiedClaims && userInfoClaims.verifiedClaims?.birthdate ? { birthdate: userInfoClaims.verifiedClaims.birthdate } : {}),
      },
      userInfoVerified: true,
    };
  }

  /** Ensures the redirect URI derived from the active ingress is HTTPS (or loopback HTTP) and targets `/auth/callback`. */
  private assertValidRedirectUri(redirectUri: string): void {
    if (!isValidIsamsRedirectUri(redirectUri)) {
      throw oidcConnectivityError(log, 'iSAMS redirect URI is invalid.', ErrorCodes.PLT_CONFIG_AUTH_PROVIDER_INVALID, HttpStatusCodes.INTERNAL_SERVER_ERROR, 'redirect_uri_invalid');
    }
  }

  private async getConfiguration(): Promise<DiscoveredConfiguration> {
    return await this.discoveryCache.getOrSet(this.config.issuer.href, async () => await this.discover());
  }

  /** Discovers the issuer's endpoints and binds `private_key_jwt`, with ID token signature checks enabled. */
  private async discover(): Promise<DiscoveredConfiguration> {
    const { clientAssertionAudience, clientId, issuer } = this.config;
    const [key, kid] = await Promise.all([this.getSigningKey(), this.getSigningKeyId()]);
    let audience: string | undefined;

    const clientAuthentication = PrivateKeyJwt(
      { key, kid },
      {
        [modifyAssertion]: (_header, payload) => {
          if (audience) {
            payload.aud = audience;
          }
        },
      },
    );

    let configuration: Configuration;

    try {
      configuration = await discovery(issuer, clientId, { [clockTolerance]: this.config.clockToleranceSeconds }, clientAuthentication, {
        [customFetch]: this.fetch,
        timeout: this.config.requestTimeoutSeconds,
        execute: [enableNonRepudiationChecks],
      });
    } catch (error) {
      throw oidcDiscoveryError(log, libraryErrorType(error));
    }

    const metadata = configuration.serverMetadata();
    audience = clientAssertionAudience === 'issuer' ? metadata.issuer : metadata.token_endpoint;

    if (!audience) {
      throw oidcDiscoveryError(log, 'token_endpoint_missing');
    }

    const userinfoEndpoint = assertHttpsDiscoveryEndpoint(metadata.userinfo_endpoint, 'userinfo_endpoint');
    return { configuration, userinfoEndpoint };
  }

  /** Fetches an encrypted `/oauth2/userinfo` response and decrypts it with the separate `-enc` RSA private key. */
  private async fetchAndDecryptUserInfo({
    userinfoEndpoint,
    metadata,
    accessToken,
    expectedSubject,
  }: {
    readonly userinfoEndpoint: string;
    readonly metadata: ReturnType<Configuration['serverMetadata']>;
    readonly accessToken: string;
    readonly expectedSubject: string;
  }): Promise<IsamsUserInfoClaims> {
    const response = await this.getEndpoint({
      url: userinfoEndpoint,
      headers: { Accept: 'application/jwt', Authorization: `Bearer ${accessToken}` },
      label: 'userinfo',
    });
    const mediaType = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();

    if (mediaType !== 'application/jwt') {
      await response.body?.cancel().catch(() => {});
      throw oidcUserInfoInvalidError(log, 'userinfo_content_type_invalid');
    }

    let jwe: string;

    try {
      jwe = await response.text();
    } catch (error) {
      throw oidcUserInfoFetchError(log, isTimeoutError(error) ? 'userinfo_request_timeout' : 'userinfo_body_read_failed');
    }

    return await decryptAndParseIsamsUserInfo({
      jwe,
      encryptionKey: this.getEncryptionKey(),
      expectedSubject,
      expectedIssuer: metadata.issuer,
      expectedAudience: this.config.clientId,
      clockToleranceSeconds: this.config.clockToleranceSeconds,
      getKey: this.createJwksKeyResolver(metadata.jwks_uri),
    });
  }

  /**
   * Returns a `jose` key resolver backed by `jwksCache`. On `ERR_JWKS_NO_MATCHING_KEY`, refreshes the
   * cached JWKS once after the 30s cooldown to pick up rotated IdP signing keys without enabling cache-busting.
   */
  private createJwksKeyResolver(jwksUri: string | undefined): JWTVerifyGetKey {
    return async (protectedHeader, token) => {
      const jwks = await this.getCachedJwks({ jwksUri, forceRefresh: false });

      try {
        return await jwks(protectedHeader, token);
      } catch (error) {
        if (error instanceof joseErrors.JWKSNoMatchingKey && this.canForceRefreshJwks()) {
          const refreshedJwks = await this.getCachedJwks({ jwksUri, forceRefresh: true });
          return await refreshedJwks(protectedHeader, token);
        }

        throw error;
      }
    };
  }

  private canForceRefreshJwks(): boolean {
    return this.config.discoveryCacheTtlMs > 0 && Temporal.Now.instant().epochMilliseconds - this.lastJwksFetchAtMs >= JWKS_REFRESH_COOLDOWN_MS;
  }

  /** Returns a cached local JWKS resolver, optionally clearing the cache first to pick up rotated keys. */
  private async getCachedJwks({ jwksUri, forceRefresh }: { readonly jwksUri: string | undefined; readonly forceRefresh: boolean }): Promise<LocalJWKSet> {
    if (!jwksUri || !isHttpsEndpoint(jwksUri)) {
      throw oidcDiscoveryError(log, 'jwks_uri_invalid');
    }

    if (forceRefresh) {
      await this.jwksCache.clear();
    }

    return await this.jwksCache.getOrSet(jwksUri, async () => {
      const jwks = await this.fetchJwks(jwksUri);
      this.lastJwksFetchAtMs = Temporal.Now.instant().epochMilliseconds;
      return jwks;
    });
  }

  /** Fetches and validates the issuer's JWKS for nested UserInfo JWS (`cty: "JWT"`) and back-channel logout verification. */
  private async fetchJwks(jwksUri: string): Promise<LocalJWKSet> {
    const response = await this.getEndpoint({ url: jwksUri, headers: { Accept: 'application/json' }, label: 'jwks' });
    let payload: unknown;

    try {
      payload = await response.json();
    } catch (error) {
      throw isTimeoutError(error) ? oidcUserInfoFetchError(log, 'jwks_request_timeout') : oidcUserInfoInvalidError(log, 'jwks_invalid_json');
    }

    if (typeof payload !== 'object' || payload === null || !('keys' in payload) || !Array.isArray(payload.keys) || payload.keys.length === 0) {
      throw oidcUserInfoInvalidError(log, 'jwks_invalid_shape');
    }

    try {
      return createLocalJWKSet(payload as JSONWebKeySet);
    } catch {
      throw oidcUserInfoInvalidError(log, 'jwks_invalid_shape');
    }
  }

  /** Shared GET helper with proxy, no redirects/retries, timeout classification, and unread body cancellation. */
  private async getEndpoint({ url, headers, label }: { readonly url: string; readonly headers: Record<string, string>; readonly label: 'userinfo' | 'jwks' }) {
    let response: Awaited<ReturnType<HttpClient['instrumentedFetch']>>;

    try {
      response = await this.httpClient.instrumentedFetch('http.client.oidc-connectivity.gets', url, {
        method: 'GET',
        headers,
        proxyUrl: this.config.httpProxyUrl,
        redirect: 'error',
        retryOptions: { retries: 0, retryConditions: {} },
        signal: AbortSignal.timeout(this.config.requestTimeoutMs),
      });
    } catch (error) {
      throw oidcUserInfoFetchError(log, isTimeoutError(error) ? `${label}_request_timeout` : `${label}_request_failed`);
    }

    if (response.status !== HttpStatusCodes.OK) {
      const bearerError = label === 'userinfo' ? parseBearerError(response.headers.get('www-authenticate')) : undefined;
      await response.body?.cancel().catch(() => {});
      throw oidcUserInfoFetchError(log, bearerError ?? (label === 'userinfo' ? `http_${response.status}` : `jwks_http_${response.status}`));
    }

    return response;
  }

  private async getSigningKey(): Promise<CryptoKey> {
    this.signingKey ??= importSigningKey(this.config.privateKey);
    return await this.signingKey;
  }

  private async getSigningKeyId(signingJwk?: { readonly kty: 'RSA'; readonly n: string; readonly e: string }): Promise<string> {
    const jwk = signingJwk ?? exportPublicRsaJwk(parsePrivateKey(Redacted.value(this.config.privateKey)));
    return await calculateJwkThumbprint(jwk, 'sha256');
  }

  private getEncryptionKey(): KeyObject {
    this.encryptionKey ??= parsePrivateKey(Redacted.value(this.config.encryptionPrivateKey));
    return this.encryptionKey;
  }
}

function assertHttpsDiscoveryEndpoint(endpoint: unknown, name: 'end_session_endpoint' | 'userinfo_endpoint'): string {
  if (!endpoint) {
    throw oidcDiscoveryError(log, `${name}_missing`);
  }

  if (!isHttpsEndpoint(endpoint)) {
    throw oidcDiscoveryError(log, `${name}_invalid`);
  }

  return endpoint;
}

function classifyRefreshTokenError(error: unknown): RefreshSessionError {
  if (error instanceof ResponseBodyError) {
    if (error.error === 'invalid_grant') {
      return new RefreshTokenInvalidGrantError();
    }

    const isTransient = TRANSIENT_OAUTH_ERROR_CODES.has(error.error) || error.status >= 500;
    const fatal = !isTransient && (error.status === 400 || error.status === 401 || OAUTH_ERROR_CODES.has(error.error));
    const reason = OAUTH_ERROR_CODES.has(error.error) ? error.error : `http_${error.status}`;
    return new RefreshTokenFailedError({ reason, fatal });
  }

  if (error instanceof WWWAuthenticateChallengeError) {
    void error.response.body?.cancel().catch(() => {});
    const fatal = error.status === 400 || error.status === 401;
    return new RefreshTokenFailedError({ reason: `http_${error.status}`, fatal });
  }

  if (error instanceof ClientError) {
    const responseStatus = error.cause instanceof globalThis.Response ? error.cause.status : undefined;
    const fatal = isOidcTokenValidationError(error) || responseStatus === 400 || responseStatus === 401;
    return new RefreshTokenFailedError({ reason: libraryErrorType(error), fatal });
  }

  return new RefreshTokenFailedError({ reason: appErrorReason(error, libraryErrorType(error)), fatal: false });
}

function epochSecondsToMs(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value * 1000 : undefined;
}

function computeAccessTokenExpiryMs({ expiresIn, receivedAtMs }: { readonly expiresIn: unknown; readonly receivedAtMs: number }): number | undefined {
  return typeof expiresIn === 'number' && Number.isFinite(expiresIn) && expiresIn >= 0 ? receivedAtMs + expiresIn * 1000 : undefined;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** Imports the registered key for RS256 (RSASSA-PKCS1-v1_5 with SHA-256); the key is not extractable. */
async function importSigningKey(privateKey: Redacted.Redacted<string>): Promise<CryptoKey> {
  const der = parsePrivateKey(Redacted.value(privateKey)).export({ format: 'der', type: 'pkcs8' });
  return await globalThis.crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
}

/** Exports strictly public RSA coordinates (`kty`, `n`, `e`) so private key parameters (`d`, `p`, `q`, `dp`, `dq`, `qi`) cannot be serialized. */
function exportPublicRsaJwk(privateKey: KeyObject): { readonly kty: 'RSA'; readonly n: string; readonly e: string } {
  const { e, kty, n } = createPublicKey(privateKey).export({ format: 'jwk' });

  if (kty !== 'RSA' || !n || !e) {
    throw new Error('Expected an RSA public key when building JWKS');
  }

  return { kty: 'RSA', n, e };
}

/**
 * Builds the OIDC `claims` JSON parameter requesting user attributes exclusively under the `userinfo` member
 * so sensitive user claims remain in the encrypted UserInfo response and out of the ID token (WP-02-M4b Section 8.0.5).
 */
function buildUserInfoClaimsParameter(scope: string): string | undefined {
  const scopes = new Set(scope.split(' '));
  const userinfo: Record<string, null> = {};

  if (scopes.has('profile')) {
    userinfo.given_name = null;
    userinfo.family_name = null;
    userinfo.locale = null;
  }

  if (scopes.has('email')) {
    userinfo.email = null;
  }

  if (scopes.has('verified_claims')) {
    userinfo.verified_claims = null;
  }

  return Object.keys(userinfo).length > 0 ? JSON.stringify({ userinfo }) : undefined;
}

/**
 * Extracts a safe `sso_correlation_id` from the validated ID token or decrypted UserInfo.
 * Omits the value if both sources provide conflicting IDs or if the value is malformed.
 */
function extractSsoCorrelationId({ idTokenValue, userInfoValue }: { readonly idTokenValue: unknown; readonly userInfoValue: unknown }): string | undefined {
  const fromIdToken = isValidSsoCorrelationId(idTokenValue) ? idTokenValue : undefined;
  const fromUserInfo = isValidSsoCorrelationId(userInfoValue) ? userInfoValue : undefined;

  if (fromIdToken !== undefined && fromUserInfo !== undefined && fromIdToken !== fromUserInfo) {
    log.debug('Conflicting sso_correlation_id between ID token and UserInfo; omitting', { [ATTR_ERROR_TYPE]: 'sso_correlation_id_mismatch' });
    return undefined;
  }

  return fromIdToken ?? fromUserInfo;
}
