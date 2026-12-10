import { ATTR_ERROR_TYPE, ERROR_TYPE_VALUE_OTHER } from '@opentelemetry/semantic-conventions';
import { Redacted, Result } from 'effect';
import { inject, injectable } from 'inversify';
import { calculateJwkThumbprint } from 'jose';
import type { JSONWebKeySet } from 'jose';
import { createPublicKey } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import {
  AuthorizationResponseError,
  ClientError,
  PrivateKeyJwt,
  ResponseBodyError,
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
import { ISAMS_CALLBACK_PATHNAME, isValidIsamsRedirectUri, isValidSsoCorrelationId } from '~/.server/auth/auth-provider-config-utils';
import type { IsamsAuthClientConfig } from '~/.server/auth/isams-auth-client-config';
import { isWellFormedCompactJws, verifyIsamsLogoutToken } from '~/.server/auth/isams-logout-token';
import { decryptAndParseIsamsUserInfo } from '~/.server/auth/isams-userinfo';
import { hasIloa2VerifiedClaims } from '~/.server/auth/isams-userinfo-schema';
import type { IsamsUserInfoClaims } from '~/.server/auth/isams-userinfo-schema';
import type { CacheFactory } from '~/.server/caching/cache-factory';
import type { LocalCache } from '~/.server/caching/local-cache';
import { TYPES } from '~/.server/constants';
import type { HttpClient } from '~/.server/http';
import { createLogger } from '~/.server/logging';
import { Traced } from '~/.server/observability/decorator';
import { parsePrivateKey } from '~/.server/utils/crypto-utils';
import { createAppError, throwAppError } from '~/.server/utils/error-utils';
import { HttpStatusCodes } from '~/constants/http-status-codes';
import type { HttpStatusCode } from '~/constants/http-status-codes';
import type { AppError } from '~/errors/app-error';
import { isAppError } from '~/errors/app-error';
import { ErrorCodes } from '~/errors/error-codes';
import type { ErrorCode } from '~/errors/error-codes';

const log = createLogger('IsamsAuthClient');

/** Error codes the provider can return at the callback or token endpoint (RFC 6749 sections 4.1.2.1 and 5.2, OIDC Core 3.1.2.6). */
const OAUTH_ERROR_CODES = new Set([
  'access_denied',
  'account_selection_required',
  'consent_required',
  'interaction_required',
  'invalid_client',
  'invalid_grant',
  'invalid_request',
  'invalid_scope',
  'login_required',
  'server_error',
  'temporarily_unavailable',
  'unauthorized_client',
  'unsupported_grant_type',
  'unsupported_response_type',
]);

/** Allowlisted RFC 6750 Bearer error codes from `WWW-Authenticate` headers on `/oauth2/userinfo`. */
const BEARER_ERROR_CODES = new Set(['invalid_request', 'invalid_token', 'insufficient_scope']);
const UNDICI_TIMEOUT_CODES = new Set(['UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']);

/** Library failures meaning the token response, including the ID token signature and claims, failed validation. */
const VALIDATION_ERROR_CODES = new Set(['OAUTH_INVALID_RESPONSE', 'OAUTH_JSON_ATTRIBUTE_COMPARISON_FAILED', 'OAUTH_JWT_CLAIM_COMPARISON_FAILED', 'OAUTH_JWT_TIMESTAMP_CHECK_FAILED', 'OAUTH_KEY_SELECTION_FAILED', 'OAUTH_PARSE_ERROR']);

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

/**
 * iSAMS OIDC authentication client: authorization code flow with PKCE (S256), `private_key_jwt` (RS256) client
 * authentication (`-sig`), encrypted `/oauth2/userinfo` JWE decryption (`-enc`), RP-initiated logout,
 * back-channel logout `logout_token` verification, and rotating refresh token exchange.
 */
@injectable()
export class IsamsAuthClient implements AuthClient {
  readonly callbackPathname = ISAMS_CALLBACK_PATHNAME;
  private readonly config: IsamsAuthClientConfig;
  private readonly httpClient: HttpClient;
  private readonly discoveryCache: LocalCache<DiscoveredConfiguration>;
  private readonly jwksCache: LocalCache<JSONWebKeySet>;
  private lastJwksFetchAtMs = 0;
  private signingKey?: Promise<CryptoKey>;
  private encryptionKey?: KeyObject;

  constructor(@inject(TYPES.IsamsAuthClientConfig) config: IsamsAuthClientConfig, @inject(TYPES.HttpClient) httpClient: HttpClient, @inject(TYPES.CacheFactory) cacheFactory: CacheFactory) {
    this.config = config;
    this.httpClient = httpClient;
    this.discoveryCache = cacheFactory.createLocalCache({ maxItems: 1, ttlMilliseconds: config.discoveryCacheTtlMs });
    this.jwksCache = cacheFactory.createLocalCache({ maxItems: 1, ttlMilliseconds: config.discoveryCacheTtlMs });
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
      throw discoveryError(libraryErrorType(error));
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
    const metadata = configuration.serverMetadata();

    if (!metadata.end_session_endpoint) {
      await this.discoveryCache.clear();
      throw discoveryError('end_session_endpoint_missing');
    }

    if (!isHttpsEndpoint(metadata.end_session_endpoint)) {
      await this.discoveryCache.clear();
      throw discoveryError('end_session_endpoint_invalid');
    }

    const parameters: Record<string, string> = {
      post_logout_redirect_uri: locale === 'fr' ? this.config.postLogoutRedirectUriFr : this.config.postLogoutRedirectUriEn,
    };

    if (idTokenRaw) {
      parameters.id_token_hint = idTokenRaw;
    }

    let endSessionUrl: URL;

    try {
      endSessionUrl = buildEndSessionUrl(configuration, parameters);
    } catch (error) {
      await this.discoveryCache.clear();
      throw discoveryError(libraryErrorType(error));
    }

    return endSessionUrl.href;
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

      const verifyWithJwks = async (forceRefresh: boolean) => {
        const jwks = await this.getCachedJwks(metadata.jwks_uri, forceRefresh);

        return await verifyIsamsLogoutToken({
          logoutToken,
          jwks,
          expectedIssuer: metadata.issuer,
          expectedAudience: this.config.clientId,
          clockToleranceSeconds: this.config.clockToleranceSeconds,
        });
      };

      let result = await verifyWithJwks(false);

      if (Result.isFailure(result) && result.failure === 'ERR_JWKS_NO_MATCHING_KEY' && this.canForceRefreshJwks()) {
        result = await verifyWithJwks(true);
      }

      if (Result.isFailure(result)) {
        return Result.fail(new InvalidLogoutTokenError({ reason: result.failure }));
      }

      return Result.succeed(result.success);
    } catch (error) {
      const reason = isAppError(error) && typeof error.meta?.reason === 'string' && /^[A-Za-z0-9_]+$/.test(error.meta.reason) ? error.meta.reason : ERROR_TYPE_VALUE_OTHER;
      return Result.fail(new LogoutTokenVerificationFailedError({ reason }));
    }
  }

  /**
   * Exchanges a rotating refresh token (`grant_type=refresh_token`) using `private_key_jwt` (RS256),
   * enforcing subject match and monotonic `auth_time` on any returned ID token.
   */
  @Traced()
  async refreshSession({ refreshToken, expectedSubject, expectedAuthTime }: RefreshSessionArgs): Promise<Result.Result<RefreshedSessionResult, RefreshSessionError>> {
    const rawRefreshToken = Redacted.value(refreshToken).trim();

    if (!rawRefreshToken) {
      return Result.fail(new RefreshTokenFailedError({ reason: 'refresh_token_missing' }));
    }

    let tokens: Awaited<ReturnType<typeof refreshTokenGrant>>;

    try {
      const { configuration } = await this.getConfiguration();
      tokens = await refreshTokenGrant(configuration, rawRefreshToken);
    } catch (error) {
      if (error instanceof ResponseBodyError && error.error === 'invalid_grant') {
        return Result.fail(new RefreshTokenInvalidGrantError());
      }

      if (error instanceof ResponseBodyError && OAUTH_ERROR_CODES.has(error.error)) {
        return Result.fail(new RefreshTokenFailedError({ reason: error.error }));
      }

      const reason = isAppError(error) && typeof error.meta?.reason === 'string' && /^[A-Za-z0-9_]+$/.test(error.meta.reason) ? error.meta.reason : libraryErrorType(error);
      return Result.fail(new RefreshTokenFailedError({ reason }));
    }

    const tokenReceivedAt = Temporal.Now.instant().epochMilliseconds;

    if (!tokens.access_token) {
      return Result.fail(new RefreshTokenFailedError({ reason: 'access_token_missing' }));
    }

    const idTokenClaims = tokens.claims();
    let refreshedAuthTime: number | undefined;
    let idTokenExpiresAt: number | undefined;
    let refreshedSid: string | undefined;

    if (idTokenClaims !== undefined) {
      if (idTokenClaims.sub !== expectedSubject) {
        return Result.fail(new RefreshTokenFailedError({ reason: 'id_token_subject_mismatch' }));
      }

      if (typeof idTokenClaims.auth_time === 'number' && Number.isFinite(idTokenClaims.auth_time)) {
        refreshedAuthTime = idTokenClaims.auth_time * 1000;

        if (expectedAuthTime !== undefined && refreshedAuthTime < expectedAuthTime) {
          return Result.fail(new RefreshTokenFailedError({ reason: 'id_token_auth_time_regression' }));
        }
      }

      if (typeof idTokenClaims.exp === 'number' && Number.isFinite(idTokenClaims.exp)) {
        idTokenExpiresAt = idTokenClaims.exp * 1000;
      }

      if (typeof idTokenClaims.sid === 'string' && idTokenClaims.sid) {
        refreshedSid = idTokenClaims.sid;
      }
    }

    const accessTokenExpiresAt = typeof tokens.expires_in === 'number' && Number.isFinite(tokens.expires_in) && tokens.expires_in >= 0 ? tokenReceivedAt + tokens.expires_in * 1000 : undefined;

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
      throw callbackInvalidError('nonce_missing');
    }

    if (expectedMaxAge !== undefined && (!Number.isInteger(expectedMaxAge) || expectedMaxAge <= 0)) {
      throw callbackInvalidError('max_age_invalid');
    }

    if (requestUrl.pathname !== new URL(redirectUri).pathname) {
      throw callbackInvalidError('unexpected_callback_path');
    }

    const states = searchParams.getAll('state');

    if (states.length !== 1 || !states[0]) {
      throw callbackInvalidError('state_missing_or_duplicated');
    }

    if (states[0] !== expectedState) {
      throwAppError('Authentication callback state does not match expected state', ErrorCodes.AUTH_OIDC_CALLBACK_STATE_MISMATCH, {
        httpStatusCode: HttpStatusCodes.BAD_REQUEST,
      });
    }

    if (searchParams.has('error')) {
      throw providerError(searchParams.get('error'));
    }

    if (searchParams.getAll('code').length !== 1 || !searchParams.get('code')) {
      throw callbackInvalidError('authorization_code_missing_or_duplicated');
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
      throw tokenRequestError(error);
    }

    const tokenReceivedAt = Temporal.Now.instant().epochMilliseconds;
    const idTokenClaims = tokens.claims();
    const idTokenRaw = tokens.id_token;

    if (idTokenClaims === undefined || !idTokenRaw) {
      throw tokenResponseInvalidError('id_token_missing');
    }

    if (typeof idTokenClaims.sub !== 'string' || !idTokenClaims.sub) {
      throw tokenResponseInvalidError('id_token_subject_missing');
    }

    if (!tokens.access_token) {
      throw tokenResponseInvalidError('access_token_missing');
    }

    const metadata = configuration.serverMetadata();
    const userInfoClaims = await this.fetchAndDecryptUserInfo(userinfoEndpoint, metadata, tokens.access_token, idTokenClaims.sub);
    const sid = typeof idTokenClaims.sid === 'string' && idTokenClaims.sid ? idTokenClaims.sid : undefined;
    const accessTokenExpiresAt = typeof tokens.expires_in === 'number' && Number.isFinite(tokens.expires_in) && tokens.expires_in >= 0 ? tokenReceivedAt + tokens.expires_in * 1000 : undefined;
    const authTime = typeof idTokenClaims.auth_time === 'number' && Number.isFinite(idTokenClaims.auth_time) ? idTokenClaims.auth_time * 1000 : undefined;
    const idTokenExpiresAt = typeof idTokenClaims.exp === 'number' && Number.isFinite(idTokenClaims.exp) ? idTokenClaims.exp * 1000 : undefined;
    const ssoCorrelationId = extractSsoCorrelationId(idTokenClaims.sso_correlation_id, userInfoClaims.ssoCorrelationId);

    const hasVerifiedClaims = hasIloa2VerifiedClaims(userInfoClaims);

    log.info('iSAMS authentication and UserInfo decryption verified');
    return {
      accessToken: tokens.access_token,
      ...(accessTokenExpiresAt !== undefined && { accessTokenExpiresAt }),
      ...(authTime !== undefined && { authTime }),
      hasVerifiedClaims,
      idToken: {
        ...(sid ? { sid } : {}),
        sub: idTokenClaims.sub,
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
        sub: idTokenClaims.sub,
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
      throw connectivityError('iSAMS redirect URI is invalid.', ErrorCodes.PLT_CONFIG_AUTH_PROVIDER_INVALID, HttpStatusCodes.INTERNAL_SERVER_ERROR, 'redirect_uri_invalid');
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
      throw discoveryError(libraryErrorType(error));
    }

    const metadata = configuration.serverMetadata();
    audience = clientAssertionAudience === 'issuer' ? metadata.issuer : metadata.token_endpoint;

    if (!audience) {
      throw discoveryError('token_endpoint_missing');
    }

    if (!metadata.userinfo_endpoint) {
      throw discoveryError('userinfo_endpoint_missing');
    }

    if (!isHttpsEndpoint(metadata.userinfo_endpoint)) {
      throw discoveryError('userinfo_endpoint_invalid');
    }

    return { configuration, userinfoEndpoint: metadata.userinfo_endpoint };
  }

  /** Fetches an encrypted `/oauth2/userinfo` response and decrypts it with the separate `-enc` RSA private key. */
  private async fetchAndDecryptUserInfo(userinfoEndpoint: string, metadata: ReturnType<Configuration['serverMetadata']>, accessToken: string, expectedSubject: string): Promise<IsamsUserInfoClaims> {
    const response = await this.getEndpoint(userinfoEndpoint, { Accept: 'application/jwt', Authorization: `Bearer ${accessToken}` }, 'userinfo');
    const mediaType = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();

    if (mediaType !== 'application/jwt') {
      await response.body?.cancel().catch(() => {});
      throw userInfoInvalidError('userinfo_content_type_invalid');
    }

    let jwe: string;

    try {
      jwe = await response.text();
    } catch (error) {
      throw userInfoFetchError(isTimeoutError(error) ? 'userinfo_request_timeout' : 'userinfo_body_read_failed');
    }

    return await decryptAndParseIsamsUserInfo({
      jwe,
      encryptionKey: this.getEncryptionKey(),
      expectedSubject,
      expectedIssuer: metadata.issuer,
      expectedAudience: this.config.clientId,
      clockToleranceSeconds: this.config.clockToleranceSeconds,
      fetchJwks: async () => await this.fetchJwks(metadata.jwks_uri),
    });
  }

  private canForceRefreshJwks(): boolean {
    if (this.config.discoveryCacheTtlMs <= 0) {
      return false;
    }

    return Temporal.Now.instant().epochMilliseconds - this.lastJwksFetchAtMs >= JWKS_REFRESH_COOLDOWN_MS;
  }

  /** Returns cached issuer JWKS, optionally clearing the cache first to pick up rotated keys. */
  private async getCachedJwks(jwksUri: string | undefined, forceRefresh: boolean): Promise<JSONWebKeySet> {
    if (!jwksUri || !isHttpsEndpoint(jwksUri)) {
      throw discoveryError('jwks_uri_invalid');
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

  /** Fetches the issuer's JWKS if `/oauth2/userinfo` returns a nested signed+encrypted JWT (`cty: "JWT"`). */
  private async fetchJwks(jwksUri: string | undefined): Promise<JSONWebKeySet> {
    if (!jwksUri || !isHttpsEndpoint(jwksUri)) {
      throw discoveryError('jwks_uri_invalid');
    }

    const response = await this.getEndpoint(jwksUri, { Accept: 'application/json' }, 'jwks');
    let payload: unknown;

    try {
      payload = await response.json();
    } catch (error) {
      throw isTimeoutError(error) ? userInfoFetchError('jwks_request_timeout') : userInfoInvalidError('jwks_invalid_json');
    }

    if (typeof payload !== 'object' || payload === null || !('keys' in payload) || !Array.isArray(payload.keys) || payload.keys.length === 0) {
      throw userInfoInvalidError('jwks_invalid_shape');
    }

    return payload as JSONWebKeySet;
  }

  /** Shared GET helper with proxy, no redirects/retries, timeout classification, and unread body cancellation. */
  private async getEndpoint(url: string, headers: Record<string, string>, label: 'userinfo' | 'jwks') {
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
      throw userInfoFetchError(isTimeoutError(error) ? `${label}_request_timeout` : `${label}_request_failed`);
    }

    if (response.status !== HttpStatusCodes.OK) {
      const bearerError = label === 'userinfo' ? parseBearerError(response.headers.get('www-authenticate')) : undefined;
      await response.body?.cancel().catch(() => {});
      throw userInfoFetchError(bearerError ?? (label === 'userinfo' ? `http_${response.status}` : `jwks_http_${response.status}`));
    }

    return response;
  }

  private async getSigningKey(): Promise<CryptoKey> {
    this.signingKey ??= importSigningKey(this.config.privateKey);
    return await this.signingKey;
  }

  private async getSigningKeyId(signingJwk?: { readonly kty: 'RSA'; readonly n: string; readonly e: string }): Promise<string> {
    if (this.config.signingKeyId) {
      return this.config.signingKeyId;
    }

    const jwk = signingJwk ?? exportPublicRsaJwk(parsePrivateKey(Redacted.value(this.config.privateKey)));
    return await calculateJwkThumbprint(jwk, 'sha256');
  }

  private getEncryptionKey(): KeyObject {
    this.encryptionKey ??= parsePrivateKey(Redacted.value(this.config.encryptionPrivateKey));
    return this.encryptionKey;
  }

  /**
   * `fetch` for openid-client so discovery, JWKS and token requests use the instrumented HTTP client and proxy.
   * Redirects are refused and retries are disabled so the client assertion and code are only sent once.
   */
  private readonly fetch: CustomFetch = async (url, options) => {
    const response = await this.httpClient.instrumentedFetch(`http.client.oidc-connectivity.${options.method === 'GET' ? 'gets' : 'posts'}`, url, {
      ...options,
      proxyUrl: this.config.httpProxyUrl,
      redirect: 'error',
      retryOptions: { retries: 0, retryConditions: {} },
    });

    return new globalThis.Response(await response.arrayBuffer(), { status: response.status, statusText: response.statusText, headers: [...response.headers] });
  };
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
function extractSsoCorrelationId(idTokenValue: unknown, userInfoValue: unknown): string | undefined {
  const fromIdToken = isValidSsoCorrelationId(idTokenValue) ? idTokenValue : undefined;
  const fromUserInfo = isValidSsoCorrelationId(userInfoValue) ? userInfoValue : undefined;

  if (fromIdToken !== undefined && fromUserInfo !== undefined && fromIdToken !== fromUserInfo) {
    log.debug('Conflicting sso_correlation_id between ID token and UserInfo; omitting', { [ATTR_ERROR_TYPE]: 'sso_correlation_id_mismatch' });
    return undefined;
  }

  return fromIdToken ?? fromUserInfo;
}

function isHttpsEndpoint(value: unknown): value is string {
  if (typeof value !== 'string' || value.includes('#') || !URL.canParse(value)) {
    return false;
  }

  const url = new URL(value);
  return url.protocol === 'https:' && url.username === '' && url.password === '' && url.hash === '';
}

/** Extracts an allowlisted RFC 6750 Bearer error code from `WWW-Authenticate`, ignoring descriptions and arbitrary text. */
function parseBearerError(header: string | null): string | undefined {
  const match = header ? /\berror=(?:"([^"]+)"|([!#$%&'*+\-.^_`|~0-9A-Za-z]+))/i.exec(header) : null;
  const code = match?.[1] ?? match?.[2];
  return code && BEARER_ERROR_CODES.has(code) ? code : undefined;
}

/** Walks `cause` because `DefaultHttpClient` wraps fetch rejections in an `AppError` carrying the timeout cause. */
function isTimeoutError(error: unknown): boolean {
  const visited = new Set<unknown>();

  for (let current = error; current instanceof Error && !visited.has(current); current = current.cause) {
    visited.add(current);
    const code = 'code' in current ? current.code : undefined;

    if (current.name === 'TimeoutError' || current.name === 'AbortError' || (typeof code === 'string' && UNDICI_TIMEOUT_CODES.has(code))) {
      return true;
    }
  }

  return false;
}

/** Only allowlisted OAuth codes are logged; provider descriptions and URIs can carry arbitrary text. */
function oauthErrorType(code: unknown): string {
  return typeof code === 'string' && OAUTH_ERROR_CODES.has(code) ? code : ERROR_TYPE_VALUE_OTHER;
}

/**
 * openid-client and oauth4webapi error codes are library constants, so they are safe to log; messages and causes are
 * not. Some failures, such as missing server metadata, come straight from oauth4webapi rather than as a `ClientError`.
 */
function libraryErrorType(error: unknown): string {
  if (error instanceof ClientError && typeof error.code === 'string') {
    return error.code;
  }

  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  return typeof code === 'string' && /^OAUTH_[A-Z_]+$/.test(code) ? code : ERROR_TYPE_VALUE_OTHER;
}

/**
 * Creates a connectivity error carrying a bounded failure reason in `meta.reason` (a fixed string, allowlisted OAuth
 * code or library error code, never provider text). The auth route logs it once with that reason; here it is only a
 * debug breadcrumb.
 */
function connectivityError(message: string, errorCode: ErrorCode, httpStatusCode: HttpStatusCode, reason: string): AppError {
  log.debug('OIDC connectivity check failed', { [ATTR_ERROR_TYPE]: reason });
  return createAppError(message, errorCode, { httpStatusCode, meta: { reason } });
}

function discoveryError(reason: string): AppError {
  return connectivityError('OIDC discovery failed.', ErrorCodes.AUTH_OIDC_CONNECTIVITY_DISCOVERY_FAILED, HttpStatusCodes.BAD_GATEWAY, reason);
}

function callbackInvalidError(reason: string): AppError {
  return connectivityError('OIDC callback is invalid.', ErrorCodes.AUTH_OIDC_CONNECTIVITY_CALLBACK_INVALID, HttpStatusCodes.BAD_REQUEST, reason);
}

function providerError(code: unknown): AppError {
  return connectivityError('OIDC provider returned an error.', ErrorCodes.AUTH_OIDC_CONNECTIVITY_PROVIDER_ERROR, HttpStatusCodes.BAD_REQUEST, oauthErrorType(code));
}

function tokenResponseInvalidError(reason: string): AppError {
  return connectivityError('OIDC token response is invalid.', ErrorCodes.AUTH_OIDC_CONNECTIVITY_TOKEN_RESPONSE_INVALID, HttpStatusCodes.BAD_GATEWAY, reason);
}

function userInfoFetchError(reason: string): AppError {
  return connectivityError('OIDC UserInfo request failed.', ErrorCodes.AUTH_OIDC_CONNECTIVITY_USERINFO_FETCH_FAILED, HttpStatusCodes.BAD_GATEWAY, reason);
}

function userInfoInvalidError(reason: string): AppError {
  return connectivityError('OIDC UserInfo response is invalid.', ErrorCodes.AUTH_OIDC_CONNECTIVITY_USERINFO_INVALID, HttpStatusCodes.BAD_GATEWAY, reason);
}

/**
 * Classifies a failed code exchange without exposing tokens, codes or provider text: validation failures mean the
 * response or ID token was rejected; provider rejections, transport failures and anything else are exchange failures.
 */
function tokenRequestError(error: unknown): AppError {
  if (error instanceof ResponseBodyError) {
    return connectivityError('OIDC token exchange failed.', ErrorCodes.AUTH_OIDC_CONNECTIVITY_TOKEN_EXCHANGE_FAILED, HttpStatusCodes.BAD_GATEWAY, oauthErrorType(error.error));
  }

  if (error instanceof AuthorizationResponseError) {
    return providerError(error.error);
  }

  if (error instanceof ClientError && VALIDATION_ERROR_CODES.has(error.code ?? '')) {
    return tokenResponseInvalidError(libraryErrorType(error));
  }

  return connectivityError('OIDC token exchange failed.', ErrorCodes.AUTH_OIDC_CONNECTIVITY_TOKEN_EXCHANGE_FAILED, HttpStatusCodes.BAD_GATEWAY, libraryErrorType(error));
}
