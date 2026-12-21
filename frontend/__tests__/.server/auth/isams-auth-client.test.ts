import { RouterContextProvider } from 'react-router';

import { Redacted, Result } from 'effect';
import { CompactEncrypt, SignJWT, calculateJwkThumbprint, compactDecrypt, createLocalJWKSet, decodeProtectedHeader, exportJWK, generateKeyPair, importJWK, jwtVerify } from 'jose';
import type { JWK, JWTPayload } from 'jose';
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto';
import { inspect } from 'node:util';
import { Headers, Response } from 'undici';
import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { InvalidLogoutTokenError, LogoutTokenVerificationFailedError, RefreshTokenFailedError, RefreshTokenInvalidGrantError } from '~/.server/auth/auth-client';
import type { HandleCallbackArgs, SigninRequest } from '~/.server/auth/auth-client';
import {
  DEFAULT_ACCOUNT_MAPPER_USERINFO_PATHNAME,
  DEFAULT_ISAMS_CLOCK_TOLERANCE_SECONDS,
  DEFAULT_ISAMS_MAX_AGE_SECONDS,
  DEFAULT_ISAMS_POST_LOGOUT_REDIRECT_URI_EN,
  DEFAULT_ISAMS_POST_LOGOUT_REDIRECT_URI_FR,
  DEFAULT_ISAMS_REQUEST_TIMEOUT_SECONDS,
  DEFAULT_ISAMS_SCOPE,
  DEFAULT_ISAMS_SESSION_MAX_LIFETIME_SECONDS,
} from '~/.server/auth/auth-provider-config-schema';
import { IsamsAuthClient } from '~/.server/auth/isams-auth-client';
import { IsamsAuthClientConfig } from '~/.server/auth/isams-auth-client-config';
import type { ServerConfig } from '~/.server/configs';
import { correlationIdContext } from '~/.server/context/correlation-context';
import type { HttpClient } from '~/.server/http/http-client';
import type { Logger } from '~/.server/logging';
import { contextStorageMiddleware } from '~/.server/middlewares/context-storage';
import { AppError } from '~/errors/app-error';
import { ErrorCodes } from '~/errors/error-codes';

import { createTestCacheFactory } from '../caching/fixtures/test-cache-factory';

const logger = vi.hoisted(() => ({ trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn() }));

vi.mock(import('~/.server/logging'), async (importOriginal) => ({
  ...(await importOriginal()),
  createLogger: () => logger as unknown as Logger,
}));

const issuer = 'https://isams.example.test/oauth2';
const clientId = 'cdcp-isams-client';
const redirectUri = 'https://cdcp.example.test/auth/callback';
const proxyUrl = 'http://proxy.example.test:3128';
const authorizationEndpoint = `${issuer}/authorize`;
const endSessionEndpoint = `${issuer}/rplogout`;
const tokenEndpoint = `${issuer}/token`;
const userinfoEndpoint = `${issuer}/userinfo`;
const postLogoutRedirectUriEn = 'https://isams.example.test/flows/isams_slo?post_logout_uri=https%3A%2F%2Fcdcp.example.test%2Fen';
const postLogoutRedirectUriFr = 'https://isams.example.test/flows/isams_slo?post_logout_uri=https%3A%2F%2Fcdcp.example.test%2Ffr';
const accountMapperBaseUri = 'https://am-api-dev.dev-dp.dts-stn.com';
const jwksUri = `${issuer}/jwks`;
const authCode = 'synthetic-authorization-code';
const accessToken = 'synthetic-access-token';
const syntheticGivenName = 'SyntheticChristopher';
const syntheticBirthdate = '1996-12-19';

const clientKeys = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const clientSigningKeyId = await calculateJwkThumbprint(await exportJWK(createPublicKey(clientKeys.publicKey)), 'sha256');
const clientEncryptionKeys = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const providerKeys = await generateKeyPair('RS256');
const attackerKeys = await generateKeyPair('RS256');
const providerJwk = { ...(await exportJWK(providerKeys.publicKey)), kid: 'provider-key', alg: 'RS256', use: 'sig' };

type OidcServerConfig = Pick<ServerConfig, 'HTTP_PROXY_URL'> & {
  AUTH_PROVIDER: 'isams';
  AUTH_ISAMS_ISSUER_URL: string;
  AUTH_ISAMS_DISCOVERY_CACHE_TTL_SECONDS: number;
  AUTH_ISAMS_CLIENT_ID: string;
  AUTH_JWT_PRIVATE_KEY: Redacted.Redacted<string>;
  AUTH_ISAMS_ENCRYPTION_PRIVATE_KEY: Redacted.Redacted<string>;
  AUTH_ISAMS_SCOPE: string;
  AUTH_ISAMS_CLIENT_ASSERTION_AUDIENCE: 'token-endpoint' | 'issuer';
  AUTH_ISAMS_MAX_AGE_SECONDS: number;
  AUTH_ISAMS_REQUEST_TIMEOUT_SECONDS: number;
  AUTH_ISAMS_CLOCK_TOLERANCE_SECONDS: number;
  AUTH_ISAMS_SESSION_MAX_LIFETIME_SECONDS: number;
  AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_EN: string;
  AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_FR: string;
};

function createServerConfig(overrides: Partial<OidcServerConfig> = {}) {
  return {
    HTTP_PROXY_URL: proxyUrl,
    AUTH_PROVIDER: 'isams' as const,
    AUTH_ISAMS_ISSUER_URL: issuer,
    AUTH_ISAMS_DISCOVERY_CACHE_TTL_SECONDS: 0,
    AUTH_ISAMS_CLIENT_ID: clientId,
    AUTH_JWT_PRIVATE_KEY: Redacted.make(clientKeys.privateKey),
    AUTH_ISAMS_ENCRYPTION_PRIVATE_KEY: Redacted.make(clientEncryptionKeys.privateKey),
    AUTH_ISAMS_SCOPE: DEFAULT_ISAMS_SCOPE,
    AUTH_ISAMS_CLIENT_ASSERTION_AUDIENCE: 'token-endpoint' as const,
    AUTH_ISAMS_MAX_AGE_SECONDS: DEFAULT_ISAMS_MAX_AGE_SECONDS,
    AUTH_ISAMS_REQUEST_TIMEOUT_SECONDS: DEFAULT_ISAMS_REQUEST_TIMEOUT_SECONDS,
    AUTH_ISAMS_CLOCK_TOLERANCE_SECONDS: DEFAULT_ISAMS_CLOCK_TOLERANCE_SECONDS,
    AUTH_ISAMS_SESSION_MAX_LIFETIME_SECONDS: DEFAULT_ISAMS_SESSION_MAX_LIFETIME_SECONDS,
    AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_EN: DEFAULT_ISAMS_POST_LOGOUT_REDIRECT_URI_EN,
    AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_FR: DEFAULT_ISAMS_POST_LOGOUT_REDIRECT_URI_FR,
    INTEROP_ACCOUNT_MAPPER_PROVIDER: 'default' as const,
    INTEROP_ACCOUNT_MAPPER_BASE_URI: accountMapperBaseUri,
    INTEROP_ACCOUNT_MAPPER_USERINFO_PATHNAME: DEFAULT_ACCOUNT_MAPPER_USERINFO_PATHNAME,
    ...overrides,
  };
}

async function createEncryptedUserInfo(
  claims: Record<string, unknown> = { sub: 'synthetic-subject', given_name: syntheticGivenName, locale: 'en-CA' },
  { publicKey = createPublicKey(clientEncryptionKeys.publicKey), alg = 'RSA-OAEP-256', enc = 'A256GCM' }: { publicKey?: ReturnType<typeof createPublicKey>; alg?: 'RSA-OAEP' | 'RSA-OAEP-256'; enc?: 'A256GCM' | 'A128CBC-HS256' } = {},
) {
  return await new CompactEncrypt(new TextEncoder().encode(JSON.stringify(claims))).setProtectedHeader({ alg, enc }).encrypt(publicKey);
}

async function createNestedUserInfo(
  claims: Record<string, unknown> = { given_name: syntheticGivenName },
  { kid = providerJwk.kid, signingKey = providerKeys.privateKey }: { kid?: string; signingKey?: CryptoKey | ReturnType<typeof createPrivateKey> } = {},
) {
  const innerJws = await new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid }).setIssuer(issuer).setAudience(clientId).setSubject('synthetic-subject').setIssuedAt().setExpirationTime('5m').sign(signingKey);
  return await new CompactEncrypt(new TextEncoder().encode(innerJws)).setProtectedHeader({ alg: 'RSA-OAEP-256', enc: 'A256GCM', cty: 'JWT' }).encrypt(createPublicKey(clientEncryptionKeys.publicKey));
}

interface IdTokenOptions {
  claims?: JWTPayload;
  issuer?: string;
  audience?: string;
  expiresAt?: number;
  signingKey?: CryptoKey;
}

async function createIdToken(nonce: string, { claims = {}, issuer: tokenIssuer = issuer, audience = clientId, expiresAt, signingKey = providerKeys.privateKey }: IdTokenOptions = {}) {
  const now = Math.floor(Date.now() / 1000);
  const payload: JWTPayload = { auth_time: now, nonce, ...claims };

  if (payload.auth_time === undefined) {
    delete payload.auth_time;
  }

  return await new SignJWT(payload)
    .setProtectedHeader({ alg: 'RS256', kid: providerJwk.kid })
    .setIssuer(tokenIssuer)
    .setAudience(audience)
    .setSubject('synthetic-subject')
    .setIssuedAt(now)
    .setExpirationTime(expiresAt ?? now + 300)
    .sign(signingKey);
}

/**
 * A fake provider: serves discovery, JWKS, token endpoint (checking the PKCE verifier), and encrypted UserInfo.
 */
class FakeProvider {
  codeChallenge?: string;
  tokenRequests: URLSearchParams[] = [];
  userinfoAuthorizationHeaders: string[] = [];
  discovery = (): Response =>
    Response.json({
      issuer,
      authorization_endpoint: authorizationEndpoint,
      end_session_endpoint: endSessionEndpoint,
      token_endpoint: tokenEndpoint,
      userinfo_endpoint: userinfoEndpoint,
      jwks_uri: jwksUri,
      response_types_supported: ['code'],
      subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: ['RS256'],
    });
  tokenResponse = async (nonce: string): Promise<Response> => Response.json({ access_token: accessToken, token_type: 'Bearer', expires_in: 300, id_token: await createIdToken(nonce) });
  refreshTokenResponse = async (): Promise<Response> => Response.json({ access_token: 'rotated-access-token', token_type: 'Bearer', expires_in: 600, refresh_token: 'rotated-refresh-token', id_token: await createIdToken('unused-nonce') });
  userinfoResponse = async (): Promise<Response> => new Response(await createEncryptedUserInfo(), { status: 200, headers: { 'content-type': 'application/jwt' } });
  jwksResponse = async (): Promise<Response> => await Promise.resolve(Response.json({ keys: [providerJwk] }));
  nonce?: string;

  readonly fetch: HttpClient['instrumentedFetch'] = async (_metricPrefix, input, options) => {
    const url = String(input);

    if (url === `${issuer}/.well-known/openid-configuration`) {
      return this.discovery();
    }

    if (url === jwksUri) {
      return await this.jwksResponse();
    }

    if (url === tokenEndpoint && options?.method === 'POST') {
      const body = new URLSearchParams(options.body as string | URLSearchParams);
      this.tokenRequests.push(body);

      if (body.get('grant_type') === 'refresh_token') {
        return await this.refreshTokenResponse();
      }

      const verifier = body.get('code_verifier') ?? '';

      if (createHash('sha256').update(verifier).digest('base64url') !== this.codeChallenge) {
        return Response.json({ error: 'invalid_grant', error_description: `synthetic-provider-detail ${verifier}` }, { status: 400 });
      }

      return await this.tokenResponse(this.nonce ?? '');
    }

    if (url === userinfoEndpoint && options?.method === 'GET') {
      const headers = new Headers(options.headers);
      this.userinfoAuthorizationHeaders.push(headers.get('authorization') ?? '');
      return await this.userinfoResponse();
    }

    return new Response('not found', { status: 404 });
  };
}

function callbackUrl(state: string, params: Record<string, string> = { code: authCode }) {
  return new URL(`${redirectUri}?${new URLSearchParams({ ...params, state })}`);
}

/** The callback arguments the auth route passes for a sign-in request, with optional overrides. */
function callbackArgs(request: SigninRequest, overrides: Partial<HandleCallbackArgs> = {}): HandleCallbackArgs {
  return {
    requestUrl: callbackUrl(request.state),
    codeVerifier: request.codeVerifier,
    ...(request.maxAge !== undefined && { expectedMaxAge: request.maxAge }),
    expectedState: request.state,
    expectedNonce: request.nonce,
    redirectUri,
    ...overrides,
  };
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }

  throw new Error('Expected the promise to reject');
}

/** Nothing sensitive may appear in the thrown error or any log entry. */
function expectNoSensitiveValues(error: unknown, request: Pick<SigninRequest, 'codeVerifier' | 'nonce' | 'state'>) {
  const exposed = `${inspect(error, { depth: 5 })} ${JSON.stringify(Object.values(logger).map((fn) => fn.mock.calls))}`;

  for (const secret of [authCode, accessToken, request.codeVerifier, request.nonce || 'nonce-missing', request.state, 'PRIVATE KEY', 'synthetic-subject', syntheticGivenName, syntheticBirthdate, 'synthetic-provider-detail']) {
    expect(exposed).not.toContain(secret);
  }
}

describe('IsamsAuthClient', () => {
  let provider: FakeProvider;
  let httpClient: ReturnType<typeof mock<HttpClient>>;

  beforeEach(() => {
    provider = new FakeProvider();
    httpClient = mock<HttpClient>();
    httpClient.instrumentedFetch.mockImplementation(provider.fetch);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  function createService(overrides: Partial<OidcServerConfig> = {}) {
    const serverConfig = createServerConfig(overrides);
    const config = new IsamsAuthClientConfig(serverConfig);
    return new IsamsAuthClient(config, httpClient, createTestCacheFactory());
  }

  async function startSignin(service: IsamsAuthClient) {
    const request = await service.generateSigninRequest(redirectUri);
    provider.codeChallenge = request.authUrl.searchParams.get('code_challenge') ?? undefined;
    provider.nonce = request.nonce;
    return request;
  }

  describe('generateSigninRequest', () => {
    it('uses the discovered authorization endpoint with S256 PKCE, state, nonce, max_age, userinfo-only claims, and the exact redirect URI', async () => {
      const { authUrl, codeVerifier, maxAge, nonce, state } = await createService().generateSigninRequest(redirectUri);

      expect(maxAge).toBe(DEFAULT_ISAMS_MAX_AGE_SECONDS);
      expect(`${authUrl.origin}${authUrl.pathname}`).toBe(authorizationEndpoint);
      expect(Object.fromEntries(authUrl.searchParams)).toEqual({
        client_id: clientId,
        response_type: 'code',
        redirect_uri: redirectUri,
        scope: DEFAULT_ISAMS_SCOPE,
        code_challenge: createHash('sha256').update(codeVerifier).digest('base64url'),
        code_challenge_method: 'S256',
        state,
        nonce,
        claims: JSON.stringify({ userinfo: { given_name: null, family_name: null, locale: null, email: null } }),
        max_age: String(DEFAULT_ISAMS_MAX_AGE_SECONDS),
      });
      expect(JSON.parse(authUrl.searchParams.get('claims') ?? '{}')).not.toHaveProperty('id_token');
    });

    it('sends the configured OIDC scopes and includes verified_claims under userinfo in the claims parameter', async () => {
      const { authUrl } = await createService({ AUTH_ISAMS_SCOPE: 'openid profile email verified_claims' }).generateSigninRequest(redirectUri);

      expect(authUrl.searchParams.get('scope')).toBe('openid profile email verified_claims');
      expect(JSON.parse(authUrl.searchParams.get('claims') ?? '{}')).toEqual({
        userinfo: { given_name: null, family_name: null, locale: null, email: null, verified_claims: null },
      });
    });

    it('omits max_age when omitMaxAge is true and omits claims when only openid and non-attribute scopes are configured', async () => {
      const result = await createService({ AUTH_ISAMS_SCOPE: 'openid account-mapper:read' }).generateSigninRequest(redirectUri, { omitMaxAge: true });

      expect(result.maxAge).toBeUndefined();
      expect(result.authUrl.searchParams.has('max_age')).toBe(false);
      expect(result.authUrl.searchParams.has('claims')).toBe(false);
    });

    it('rejects a redirect URI other than the registered one without contacting the provider', async () => {
      await expect(createService().generateSigninRequest('https://cdcp.example.test/auth/callback/raoidc')).rejects.toMatchObject({ errorCode: ErrorCodes.PLT_CONFIG_AUTH_PROVIDER_INVALID, meta: { reason: 'redirect_uri_invalid' } });

      expect(httpClient.instrumentedFetch).not.toHaveBeenCalled();
    });

    it('creates fresh correlation values for each attempt', async () => {
      const service = createService({ AUTH_ISAMS_DISCOVERY_CACHE_TTL_SECONDS: 10 });
      const first = await service.generateSigninRequest(redirectUri);
      const second = await service.generateSigninRequest(redirectUri);

      expect(second.state).not.toBe(first.state);
      expect(second.nonce).not.toBe(first.nonce);
      expect(second.codeVerifier).not.toBe(first.codeVerifier);
    });

    it('uses the proxy, refuses redirects and disables retries for provider requests', async () => {
      await createService().generateSigninRequest(redirectUri);

      expect(httpClient.instrumentedFetch).toHaveBeenCalledWith('http.client.oidc-connectivity.gets', expect.anything(), expect.objectContaining({ proxyUrl, redirect: 'error', retryOptions: { retries: 0, retryConditions: {} } }));
    });

    it('fails when discovery is unavailable', async () => {
      provider.discovery = () => new Response('unavailable', { status: 503 });

      await expect(createService().generateSigninRequest(redirectUri)).rejects.toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_DISCOVERY_FAILED, httpStatusCode: 502, meta: { reason: expect.stringMatching(/^OAUTH_/) } });

      // The auth route owns the failure log; the service leaves only a debug breadcrumb.
      expect(logger.debug).toHaveBeenCalledWith('OIDC connectivity check failed', expect.objectContaining({ 'error.type': expect.stringMatching(/^OAUTH_/) }));
      expect(logger.warn).not.toHaveBeenCalled();
      expect(logger.error).not.toHaveBeenCalled();
    });

    it('does not cache discovery by default', async () => {
      const service = createService();
      await service.generateSigninRequest(redirectUri);
      provider.discovery = () => new Response('unavailable', { status: 503 });

      await expect(service.generateSigninRequest(redirectUri)).rejects.toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_DISCOVERY_FAILED });
    });

    it('reuses discovery only until the configured TTL and does not cache failures', async () => {
      vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z') });
      const service = createService({ AUTH_ISAMS_DISCOVERY_CACHE_TTL_SECONDS: 10 });
      const discovery = provider.discovery;
      await service.generateSigninRequest(redirectUri);
      provider.discovery = () => new Response('unavailable', { status: 503 });

      await vi.advanceTimersByTimeAsync(9999);
      await expect(service.generateSigninRequest(redirectUri)).resolves.toMatchObject({ authUrl: expect.any(URL) });
      expect(httpClient.instrumentedFetch).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(2);
      await expect(service.generateSigninRequest(redirectUri)).rejects.toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_DISCOVERY_FAILED });

      provider.discovery = discovery;
      await expect(service.generateSigninRequest(redirectUri)).resolves.toMatchObject({ authUrl: expect.any(URL) });
      expect(httpClient.instrumentedFetch).toHaveBeenCalledTimes(3);
    });

    it.each([
      ['is missing', undefined, 'OAUTH_MISSING_SERVER_METADATA'],
      ['is not HTTPS', 'http://isams.example.test/oauth2/authorize', 'OAUTH_HTTP_REQUEST_FORBIDDEN'],
    ])('fails as a discovery error when the authorization endpoint %s', async (_label, endpoint, reason) => {
      const discovery = provider.discovery;
      const metadata = (await discovery().json()) as Record<string, unknown>;
      const service = createService({ AUTH_ISAMS_DISCOVERY_CACHE_TTL_SECONDS: 10 });
      provider.discovery = () => Response.json({ ...metadata, authorization_endpoint: endpoint });

      await expect(service.generateSigninRequest(redirectUri)).rejects.toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_DISCOVERY_FAILED, httpStatusCode: 502, meta: { reason } });
      provider.discovery = discovery;
      await expect(service.generateSigninRequest(redirectUri)).resolves.toMatchObject({ authUrl: expect.any(URL) });
    });

    it.each([
      ['is missing', undefined, 'userinfo_endpoint_missing'],
      ['is not HTTPS', 'http://isams.example.test/oauth2/userinfo', 'userinfo_endpoint_invalid'],
    ])('fails as a discovery error when the userinfo endpoint %s', async (_label, endpoint, reason) => {
      const metadata = (await provider.discovery().json()) as Record<string, unknown>;
      provider.discovery = () => Response.json({ ...metadata, userinfo_endpoint: endpoint });

      await expect(createService().generateSigninRequest(redirectUri)).rejects.toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_DISCOVERY_FAILED, httpStatusCode: 502, meta: { reason } });
    });

    it('fails when the discovered issuer does not match the configured issuer', async () => {
      const original = provider.discovery();
      const metadata = (await original.json()) as Record<string, unknown>;
      provider.discovery = () => Response.json({ ...metadata, issuer: 'https://other.example.test/oauth2' });

      await expect(createService().generateSigninRequest(redirectUri)).rejects.toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_DISCOVERY_FAILED });
    });
  });

  describe('generateSignoutRequest', () => {
    it.each([
      ['en' as const, postLogoutRedirectUriEn],
      ['fr' as const, postLogoutRedirectUriFr],
    ])('builds the RP-initiated logout URL for %s with id_token_hint and a single-encoded intermediary SLO URI', async (locale, expectedPostLogoutUri) => {
      const idTokenRaw = 'synthetic-id-token-jwt-canary';
      const service = createService({
        AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_EN: postLogoutRedirectUriEn,
        AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_FR: postLogoutRedirectUriFr,
      });

      const signoutHref = await service.generateSignoutRequest({ idToken: { sub: 'synthetic-subject' }, idTokenRaw, locale });
      const signoutUrl = new URL(signoutHref);

      expect(`${signoutUrl.origin}${signoutUrl.pathname}`).toBe(endSessionEndpoint);
      expect(signoutUrl.searchParams.get('client_id')).toBe(clientId);
      expect(signoutUrl.searchParams.get('id_token_hint')).toBe(idTokenRaw);
      // Decoding the query parameter once must yield the verbatim platform intermediary SLO URI (with its embedded post_logout_uri still encoded once).
      expect(signoutUrl.searchParams.get('post_logout_redirect_uri')).toBe(expectedPostLogoutUri);
      expect(signoutHref).toContain(`post_logout_redirect_uri=${encodeURIComponent(expectedPostLogoutUri)}`);
      expect(JSON.stringify(Object.values(logger).map((fn) => fn.mock.calls))).not.toContain(idTokenRaw);
    });

    it('omits id_token_hint when idTokenRaw is not provided', async () => {
      const service = createService({ AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_EN: postLogoutRedirectUriEn });

      const signoutUrl = new URL(await service.generateSignoutRequest({ idToken: { sub: 'synthetic-subject' }, locale: 'en' }));

      expect(signoutUrl.searchParams.get('client_id')).toBe(clientId);
      expect(signoutUrl.searchParams.has('id_token_hint')).toBe(false);
      expect(signoutUrl.searchParams.get('post_logout_redirect_uri')).toBe(postLogoutRedirectUriEn);
    });

    it('uses the configured default EN and FR post-logout redirect URIs when no overrides are set', async () => {
      const service = createService();

      const enUrl = new URL(await service.generateSignoutRequest({ idToken: { sub: 'synthetic-subject' }, idTokenRaw: 'synthetic-id-token-jwt', locale: 'en' }));
      const frUrl = new URL(await service.generateSignoutRequest({ idToken: { sub: 'synthetic-subject' }, idTokenRaw: 'synthetic-id-token-jwt', locale: 'fr' }));

      expect(enUrl.searchParams.get('post_logout_redirect_uri')).toBe(DEFAULT_ISAMS_POST_LOGOUT_REDIRECT_URI_EN);
      expect(frUrl.searchParams.get('post_logout_redirect_uri')).toBe(DEFAULT_ISAMS_POST_LOGOUT_REDIRECT_URI_FR);
    });

    it.each([
      ['is missing', undefined, 'end_session_endpoint_missing'],
      ['is not HTTPS', 'http://isams.example.test/oauth2/rplogout', 'end_session_endpoint_invalid'],
      ['contains credentials', 'https://user:pass@isams.example.test/oauth2/rplogout', 'end_session_endpoint_invalid'],
      ['contains a fragment', 'https://isams.example.test/oauth2/rplogout#frag', 'end_session_endpoint_invalid'],
      ['contains a trailing empty fragment', 'https://isams.example.test/oauth2/rplogout#', 'end_session_endpoint_invalid'],
    ])('fails as a discovery error and clears cache when end_session_endpoint %s', async (_label, endpoint, reason) => {
      const originalDiscovery = provider.discovery;
      const metadata = (await originalDiscovery().json()) as Record<string, unknown>;
      const service = createService({ AUTH_ISAMS_DISCOVERY_CACHE_TTL_SECONDS: 10 });
      provider.discovery = () => Response.json({ ...metadata, end_session_endpoint: endpoint });

      await expect(service.generateSignoutRequest({ idToken: { sub: 'synthetic-subject' }, idTokenRaw: 'synthetic-id-token-jwt-canary', locale: 'en' })).rejects.toMatchObject({
        errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_DISCOVERY_FAILED,
        httpStatusCode: 502,
        meta: { reason },
      });

      expect(JSON.stringify(Object.values(logger).map((fn) => fn.mock.calls))).not.toContain('synthetic-id-token-jwt-canary');

      provider.discovery = originalDiscovery;
      await expect(service.generateSignoutRequest({ idToken: { sub: 'synthetic-subject' }, locale: 'en' })).resolves.toContain(endSessionEndpoint);
    });

    it('fails as a discovery error when discovery is unavailable without leaking idTokenRaw', async () => {
      provider.discovery = () => new Response('unavailable', { status: 503 });
      const idTokenRaw = 'synthetic-id-token-jwt-canary';

      const error = await rejectionOf(createService().generateSignoutRequest({ idToken: { sub: 'synthetic-subject' }, idTokenRaw, locale: 'en' }));

      expect(error).toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_DISCOVERY_FAILED, httpStatusCode: 502, meta: { reason: expect.stringMatching(/^OAUTH_/) } });
      expect(`${inspect(error, { depth: 5 })} ${JSON.stringify(Object.values(logger).map((fn) => fn.mock.calls))}`).not.toContain(idTokenRaw);
    });
  });

  describe('getJwks', () => {
    it('returns distinct public sig and enc RSA JWKs with RFC 7638 thumbprint kids without leaking private key fields', async () => {
      const { keys } = await createService().getJwks();
      expect(keys).toHaveLength(2);

      const [sigKey, encKey] = keys;
      assert(sigKey && encKey);
      expect(sigKey).toEqual({
        kty: 'RSA',
        n: expect.any(String),
        e: 'AQAB',
        kid: clientSigningKeyId,
        use: 'sig',
        alg: 'RS256',
      });
      expect(encKey).toEqual({
        kty: 'RSA',
        n: expect.any(String),
        e: 'AQAB',
        kid: await calculateJwkThumbprint(encKey as JWK, 'sha256'),
        use: 'enc',
        alg: 'RSA-OAEP-256',
      });

      for (const key of keys) {
        for (const privateParam of ['d', 'p', 'q', 'dp', 'dq', 'qi']) {
          expect(key).not.toHaveProperty(privateParam);
        }
      }

      // Verify cryptographic round-trip using the published public JWKs.
      const jwt = await new SignJWT({ sub: 'client' }).setProtectedHeader({ alg: 'RS256', kid: clientSigningKeyId }).sign(createPrivateKey(clientKeys.privateKey));
      await expect(jwtVerify(jwt, createLocalJWKSet({ keys: keys as JWK[] }))).resolves.toMatchObject({ payload: { sub: 'client' } });

      const encPublicKey = await importJWK(encKey as JWK, 'RSA-OAEP-256');
      const jwe = await new CompactEncrypt(new TextEncoder().encode('hello')).setProtectedHeader({ alg: 'RSA-OAEP-256', enc: 'A256GCM', kid: encKey.kid }).encrypt(encPublicKey);
      const decrypted = await compactDecrypt(jwe, createPrivateKey(clientEncryptionKeys.privateKey));
      expect(new TextDecoder().decode(decrypted.plaintext)).toBe('hello');
    });
  });

  describe('handleCallback', () => {
    it('returns an authenticated iSAMS result with session claims, raw ID token, and access token expiry', async () => {
      const service = createService({ AUTH_ISAMS_DISCOVERY_CACHE_TTL_SECONDS: 10 });
      const request = await startSignin(service);
      provider.discovery = () => new Response('unavailable', { status: 503 });

      const result = await service.handleCallback(callbackArgs(request));

      expect(result).toEqual({
        outcome: 'authenticated',
        issuer,
        userInfoVerified: true,
        hasVerifiedClaims: false,
        accessToken,
        accessTokenExpiresAt: expect.any(Number),
        authTime: expect.any(Number),
        idToken: { sub: 'synthetic-subject', locale: 'en-CA' },
        idTokenExpiresAt: expect.any(Number),
        idTokenRaw: expect.any(String),
        sessionMaxLifetimeSeconds: DEFAULT_ISAMS_SESSION_MAX_LIFETIME_SECONDS,
        userInfo: { sub: 'synthetic-subject', profile: { givenName: syntheticGivenName, locale: 'en-CA' } },
        userInfoToken: { sub: 'synthetic-subject', locale: 'en-CA' },
      });
      expect(provider.userinfoAuthorizationHeaders).toEqual([`Bearer ${accessToken}`]);
      expect(httpClient.instrumentedFetch).not.toHaveBeenCalledWith('http.client.account-mapper.gets', expect.anything(), expect.anything());
      expect(JSON.stringify(Object.values(logger).map((fn) => fn.mock.calls))).not.toContain(syntheticGivenName);
    });

    it('reports hasVerifiedClaims when ILoA2 verified_claims are present without logging claims', async () => {
      const service = createService({ AUTH_ISAMS_SCOPE: 'openid profile email verified_claims' });
      const request = await startSignin(service);
      provider.userinfoResponse = async () =>
        new Response(
          await createEncryptedUserInfo(
            { sub: 'synthetic-subject', given_name: 'Chris', verified_claims: { trust_framework: 'ca_gc_tf', assurance_level: 'ILoA2', given_name: syntheticGivenName, birthdate: syntheticBirthdate } },
            { alg: 'RSA-OAEP', enc: 'A128CBC-HS256' },
          ),
          { status: 200, headers: { 'content-type': 'application/jwt; charset=utf-8' } },
        );

      const result = await service.handleCallback(callbackArgs(request));

      expect(result).toEqual({
        outcome: 'authenticated',
        issuer,
        userInfoVerified: true,
        hasVerifiedClaims: true,
        accessToken,
        accessTokenExpiresAt: expect.any(Number),
        authTime: expect.any(Number),
        idToken: { sub: 'synthetic-subject' },
        idTokenExpiresAt: expect.any(Number),
        idTokenRaw: expect.any(String),
        sessionMaxLifetimeSeconds: DEFAULT_ISAMS_SESSION_MAX_LIFETIME_SECONDS,
        userInfo: {
          sub: 'synthetic-subject',
          profile: { givenName: 'Chris' },
          verifiedClaims: { trustFramework: 'ca_gc_tf', assuranceLevel: 'ILoA2', givenName: syntheticGivenName, birthdate: syntheticBirthdate },
        },
        userInfoToken: { sub: 'synthetic-subject', birthdate: syntheticBirthdate },
      });
      const logged = JSON.stringify(Object.values(logger).map((fn) => fn.mock.calls));
      expect(logged).not.toContain(syntheticGivenName);
      expect(logged).not.toContain(syntheticBirthdate);
    });

    it('omits birthdate from userInfoToken when verified_claims has ILoA1 assurance instead of ILoA2', async () => {
      const service = createService({ AUTH_ISAMS_SCOPE: 'openid profile email verified_claims' });
      const request = await startSignin(service);
      provider.userinfoResponse = async () =>
        new Response(
          await createEncryptedUserInfo({
            sub: 'synthetic-subject',
            birthdate: syntheticBirthdate,
            verified_claims: { trust_framework: 'ca_gc_tf', assurance_level: 'ILoA1', birthdate: syntheticBirthdate },
          }),
          { status: 200, headers: { 'content-type': 'application/jwt' } },
        );

      const result = await service.handleCallback(callbackArgs(request));

      expect(result.hasVerifiedClaims).toBe(false);
      expect(result.userInfoToken).toEqual({ sub: 'synthetic-subject' });
    });

    it.each([
      ['unencrypted application/json response', async () => await Promise.resolve(Response.json({ sub: 'synthetic-subject', given_name: syntheticGivenName })), ErrorCodes.AUTH_OIDC_CONNECTIVITY_USERINFO_INVALID, 'userinfo_content_type_invalid'],
      [
        'signing key used instead of encryption key',
        async () => new Response(await createEncryptedUserInfo(undefined, { publicKey: createPublicKey(clientKeys.publicKey) }), { status: 200, headers: { 'content-type': 'application/jwt' } }),
        ErrorCodes.AUTH_OIDC_CONNECTIVITY_USERINFO_INVALID,
        'ERR_JWE_DECRYPTION_FAILED',
      ],
      [
        'mismatched UserInfo sub',
        async () => new Response(await createEncryptedUserInfo({ sub: 'other-subject', given_name: syntheticGivenName }), { status: 200, headers: { 'content-type': 'application/jwt' } }),
        ErrorCodes.AUTH_OIDC_CONNECTIVITY_USERINFO_INVALID,
        'userinfo_subject_mismatch',
      ],
      [
        '401 with WWW-Authenticate Bearer error',
        async () => await Promise.resolve(new Response('synthetic-provider-detail', { status: 401, headers: { 'www-authenticate': 'Bearer error="invalid_token", error_description="synthetic-provider-detail"' } })),
        ErrorCodes.AUTH_OIDC_CONNECTIVITY_USERINFO_FETCH_FAILED,
        'invalid_token',
      ],
      [
        'wrapped TimeoutError rejection',
        async () => await Promise.reject(new AppError('HTTP request did not complete.', ErrorCodes.API_HTTP_REQUEST_FAILED, { cause: new DOMException('timed out', 'TimeoutError') })),
        ErrorCodes.AUTH_OIDC_CONNECTIVITY_USERINFO_FETCH_FAILED,
        'userinfo_request_timeout',
      ],
      ['transport failure', async () => await Promise.reject(new Error('synthetic-provider-detail')), ErrorCodes.AUTH_OIDC_CONNECTIVITY_USERINFO_FETCH_FAILED, 'userinfo_request_failed'],
    ])('rejects UserInfo %s without leaking details', async (_label, respond, expectedErrorCode, expectedReason) => {
      const service = createService();
      const request = await startSignin(service);
      provider.userinfoResponse = respond;

      const error = await rejectionOf(service.handleCallback(callbackArgs(request)));

      expect(error).toMatchObject({ errorCode: expectedErrorCode, httpStatusCode: 502, meta: { reason: expectedReason } });
      expectNoSensitiveValues(error, request);
    });

    it('verifies a nested JWS UserInfo response (cty: JWT) via the discovered JWKS endpoint', async () => {
      const service = createService();
      const request = await startSignin(service);
      provider.userinfoResponse = async () =>
        new Response(await createNestedUserInfo({ given_name: syntheticGivenName, verified_claims: { trust_framework: 'ca_gc_tf', assurance_level: 'ILoA2', birthdate: syntheticBirthdate } }), {
          status: 200,
          headers: { 'content-type': 'application/jwt' },
        });

      const result = await service.handleCallback(callbackArgs(request));

      expect(result).toEqual({
        outcome: 'authenticated',
        issuer,
        userInfoVerified: true,
        hasVerifiedClaims: true,
        accessToken,
        accessTokenExpiresAt: expect.any(Number),
        authTime: expect.any(Number),
        idToken: { sub: 'synthetic-subject' },
        idTokenExpiresAt: expect.any(Number),
        idTokenRaw: expect.any(String),
        sessionMaxLifetimeSeconds: DEFAULT_ISAMS_SESSION_MAX_LIFETIME_SECONDS,
        userInfo: {
          sub: 'synthetic-subject',
          profile: { givenName: syntheticGivenName },
          verifiedClaims: { trustFramework: 'ca_gc_tf', assuranceLevel: 'ILoA2', birthdate: syntheticBirthdate },
        },
        userInfoToken: { sub: 'synthetic-subject', birthdate: syntheticBirthdate },
      });
      expect(httpClient.instrumentedFetch).toHaveBeenCalledWith('http.client.oidc-connectivity.gets', jwksUri, expect.objectContaining({ method: 'GET', proxyUrl, redirect: 'error', retryOptions: { retries: 0, retryConditions: {} } }));
    });

    it.each([
      ['non-200 status', async () => await Promise.resolve(new Response('unavailable', { status: 503 })), ErrorCodes.AUTH_OIDC_CONNECTIVITY_USERINFO_FETCH_FAILED, 'jwks_http_503'],
      ['invalid JSON', async () => await Promise.resolve(new Response('not-json', { status: 200 })), ErrorCodes.AUTH_OIDC_CONNECTIVITY_USERINFO_INVALID, 'jwks_invalid_json'],
      ['empty keys array', async () => await Promise.resolve(Response.json({ keys: [] })), ErrorCodes.AUTH_OIDC_CONNECTIVITY_USERINFO_INVALID, 'jwks_invalid_shape'],
      [
        'wrapped timeout error',
        async () => await Promise.reject(new AppError('HTTP request did not complete.', ErrorCodes.API_HTTP_REQUEST_FAILED, { cause: new DOMException('timed out', 'TimeoutError') })),
        ErrorCodes.AUTH_OIDC_CONNECTIVITY_USERINFO_FETCH_FAILED,
        'jwks_request_timeout',
      ],
    ])('reports %s from JWKS when verifying a nested JWS UserInfo response', async (_label, respondAfterIdToken, expectedErrorCode, expectedReason) => {
      const service = createService();
      const request = await startSignin(service);
      provider.userinfoResponse = async () => new Response(await createNestedUserInfo(), { status: 200, headers: { 'content-type': 'application/jwt' } });

      let jwksCalls = 0;

      provider.jwksResponse = async () => ((jwksCalls += 1) === 1 ? Response.json({ keys: [providerJwk] }) : await respondAfterIdToken());

      const error = await rejectionOf(service.handleCallback(callbackArgs(request)));

      expect(error).toMatchObject({ errorCode: expectedErrorCode, httpStatusCode: 502, meta: { reason: expectedReason } });
      expectNoSensitiveValues(error, request);
    });

    it('caches issuer JWKS for nested JWS UserInfo responses and refreshes once after cooldown on key rotation', async () => {
      vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T12:00:00Z') });
      const service = createService({ AUTH_ISAMS_DISCOVERY_CACHE_TTL_SECONDS: 60 });

      const rotatedKeys = generateKeyPairSync('rsa', {
        modulusLength: 2048,
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        publicKeyEncoding: { type: 'spki', format: 'pem' },
      });
      const rotatedJwk = { ...(await exportJWK(createPublicKey(rotatedKeys.publicKey))), kid: 'provider-key-rotated', use: 'sig', alg: 'RS256' };
      let serveRotatedKey = false;
      let jwksFetches = 0;

      provider.jwksResponse = async () => {
        jwksFetches += 1;
        return await Promise.resolve(Response.json({ keys: serveRotatedKey ? [providerJwk, rotatedJwk] : [providerJwk] }));
      };

      provider.userinfoResponse = async () => new Response(await createNestedUserInfo(), { status: 200, headers: { 'content-type': 'application/jwt' } });

      // First callback populates both openid-client's JWKS cache (1) and jwksCache (2).
      const firstRequest = await startSignin(service);
      await expect(service.handleCallback(callbackArgs(firstRequest))).resolves.toMatchObject({ outcome: 'authenticated' });
      expect(jwksFetches).toBe(2);

      // Second callback reuses cached JWKS without another HTTP fetch.
      const secondRequest = await startSignin(service);
      await expect(service.handleCallback(callbackArgs(secondRequest))).resolves.toMatchObject({ outcome: 'authenticated' });
      expect(jwksFetches).toBe(2);

      // Within the 30s cooldown, an unknown kid does not bust jwksCache.
      serveRotatedKey = true;
      provider.userinfoResponse = async () =>
        new Response(await createNestedUserInfo({ given_name: syntheticGivenName }, { kid: 'provider-key-rotated', signingKey: createPrivateKey(rotatedKeys.privateKey) }), {
          status: 200,
          headers: { 'content-type': 'application/jwt' },
        });
      const cooldownRequest = await startSignin(service);
      await expect(service.handleCallback(callbackArgs(cooldownRequest))).rejects.toMatchObject({
        errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_USERINFO_INVALID,
        meta: { reason: 'ERR_JWKS_NO_MATCHING_KEY' },
      });
      expect(jwksFetches).toBe(2);

      // After the 30s cooldown elapses, unknown kid refreshes jwksCache once and succeeds against the rotated key.
      await vi.advanceTimersByTimeAsync(31_000);
      const rotatedRequest = await startSignin(service);
      await expect(service.handleCallback(callbackArgs(rotatedRequest))).resolves.toMatchObject({ outcome: 'authenticated' });
      expect(jwksFetches).toBe(3);
    });

    it('cancels unread UserInfo response bodies on early error exits', async () => {
      const service = createService();
      const request = await startSignin(service);
      const cancel = vi.fn(async () => await Promise.resolve());
      provider.userinfoResponse = async () =>
        await Promise.resolve({
          status: 200,
          headers: new Headers({ 'content-type': 'application/json' }),
          body: { cancel },
        } as unknown as Response);

      await expect(service.handleCallback(callbackArgs(request))).rejects.toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_USERINFO_INVALID, meta: { reason: 'userinfo_content_type_invalid' } });
      expect(cancel).toHaveBeenCalledOnce();
    });

    it('sends the code, original verifier, exact redirect URI and an RS256 private_key_jwt assertion to the token endpoint', async () => {
      const service = createService();
      const request = await startSignin(service);

      await service.handleCallback(callbackArgs(request));

      const [body] = provider.tokenRequests;
      expect(provider.tokenRequests).toHaveLength(1);
      expect(body?.get('grant_type')).toBe('authorization_code');
      expect(body?.get('code')).toBe(authCode);
      expect(body?.get('code_verifier')).toBe(request.codeVerifier);
      expect(body?.get('redirect_uri')).toBe(redirectUri);
      expect(body?.get('client_id')).toBe(clientId);
      expect(body?.get('client_assertion_type')).toBe('urn:ietf:params:oauth:client-assertion-type:jwt-bearer');

      const assertion = body?.get('client_assertion') ?? '';
      expect(decodeProtectedHeader(assertion)).toEqual({ alg: 'RS256', kid: clientSigningKeyId });
      const { payload } = await jwtVerify(assertion, createPublicKey(clientKeys.publicKey), { algorithms: ['RS256'], audience: tokenEndpoint, issuer: clientId, subject: clientId });
      expect(payload.jti).toEqual(expect.any(String));
    });

    it('uses the issuer as the assertion audience when configured', async () => {
      const service = createService({ AUTH_ISAMS_CLIENT_ASSERTION_AUDIENCE: 'issuer' });
      const request = await startSignin(service);

      await service.handleCallback(callbackArgs(request));

      await expect(jwtVerify(provider.tokenRequests[0]?.get('client_assertion') ?? '', createPublicKey(clientKeys.publicKey), { audience: issuer })).resolves.toBeDefined();
    });

    it('rejects a mismatched state before contacting the provider', async () => {
      const service = createService();
      const request = await startSignin(service);
      httpClient.instrumentedFetch.mockClear();

      const error = await rejectionOf(service.handleCallback(callbackArgs(request, { requestUrl: callbackUrl('forged-state') })));

      expect(error).toBeInstanceOf(AppError);
      expect(error).toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CALLBACK_STATE_MISMATCH });

      expect(httpClient.instrumentedFetch).not.toHaveBeenCalled();
      expectNoSensitiveValues(error, request);
    });

    it('carries the request correlation ID on service errors', async () => {
      const service = createService();
      const request = await startSignin(service);
      const context = new RouterContextProvider();
      context.set(correlationIdContext, 'request-correlation-id');
      const url = new URL(redirectUri);
      let error: unknown;

      await contextStorageMiddleware({ context, params: {}, pattern: '', request: new Request(url), url }, async () => {
        error = await rejectionOf(service.handleCallback(callbackArgs(request, { requestUrl: callbackUrl('forged-state') })));
        return new globalThis.Response(null, { status: 204 });
      });

      expect(error).toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CALLBACK_STATE_MISMATCH, correlationId: 'request-correlation-id' });
    });

    it('rejects a duplicated state parameter', async () => {
      const service = createService();
      const request = await startSignin(service);
      const url = callbackUrl(request.state);
      url.searchParams.append('state', request.state);

      await expect(service.handleCallback(callbackArgs(request, { requestUrl: url }))).rejects.toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_CALLBACK_INVALID, meta: { reason: 'state_missing_or_duplicated' } });
    });

    it('treats expires_in: 0 as immediately expired and anchors expiry before UserInfo fetch', async () => {
      vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z') });
      const service = createService();
      const request = await startSignin(service);
      const tokenIssuedAt = Temporal.Now.instant().epochMilliseconds;

      provider.tokenResponse = async (nonce) => Response.json({ access_token: accessToken, token_type: 'Bearer', expires_in: 0, id_token: await createIdToken(nonce) });

      provider.userinfoResponse = async () => {
        await vi.advanceTimersByTimeAsync(2500);
        return new Response(await createEncryptedUserInfo(), { status: 200, headers: { 'content-type': 'application/jwt' } });
      };

      const result = await service.handleCallback(callbackArgs(request));

      expect(result.accessTokenExpiresAt).toBe(tokenIssuedAt);
    });

    it('preserves the ID token sid claim when present', async () => {
      const service = createService();
      const request = await startSignin(service);
      provider.tokenResponse = async (nonce) => Response.json({ access_token: accessToken, token_type: 'Bearer', expires_in: 300, id_token: await createIdToken(nonce, { claims: { sid: 'isams-session-123' } }) });

      const result = await service.handleCallback(callbackArgs(request));

      expect(result.idToken).toEqual({ sid: 'isams-session-123', sub: 'synthetic-subject', locale: 'en-CA' });
    });

    it('extracts sso_correlation_id from ID token or UserInfo, omits conflicting or malformed values', async () => {
      const service = createService();

      // Matching value present in both ID token and UserInfo
      const bothMatchRequest = await startSignin(service);
      provider.tokenResponse = async (nonce) => Response.json({ access_token: accessToken, token_type: 'Bearer', expires_in: 300, id_token: await createIdToken(nonce, { claims: { sso_correlation_id: 'sso-corr-match' } }) });
      provider.userinfoResponse = async () => new Response(await createEncryptedUserInfo({ sub: 'synthetic-subject', sso_correlation_id: 'sso-corr-match' }), { status: 200, headers: { 'content-type': 'application/jwt' } });
      expect((await service.handleCallback(callbackArgs(bothMatchRequest))).ssoCorrelationId).toBe('sso-corr-match');

      // Fallback to UserInfo when absent from ID token
      const userInfoOnlyRequest = await startSignin(service);
      provider.tokenResponse = async (nonce) => Response.json({ access_token: accessToken, token_type: 'Bearer', expires_in: 300, id_token: await createIdToken(nonce) });
      provider.userinfoResponse = async () => new Response(await createEncryptedUserInfo({ sub: 'synthetic-subject', sso_correlation_id: 'sso-corr-userinfo' }), { status: 200, headers: { 'content-type': 'application/jwt' } });
      expect((await service.handleCallback(callbackArgs(userInfoOnlyRequest))).ssoCorrelationId).toBe('sso-corr-userinfo');

      // Conflicting values between ID token and UserInfo are omitted rather than guessed
      const conflictRequest = await startSignin(service);
      provider.tokenResponse = async (nonce) => Response.json({ access_token: accessToken, token_type: 'Bearer', expires_in: 300, id_token: await createIdToken(nonce, { claims: { sso_correlation_id: 'sso-corr-a' } }) });
      provider.userinfoResponse = async () => new Response(await createEncryptedUserInfo({ sub: 'synthetic-subject', sso_correlation_id: 'sso-corr-b' }), { status: 200, headers: { 'content-type': 'application/jwt' } });
      expect((await service.handleCallback(callbackArgs(conflictRequest))).ssoCorrelationId).toBeUndefined();
      expect(logger.debug).toHaveBeenCalledWith('Conflicting sso_correlation_id between ID token and UserInfo; omitting', { 'error.type': 'sso_correlation_id_mismatch' });
    });

    it.each(['bad\r\nheader', '900-000-001', 'prefix-900000001', 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1In0.c2ln', 'user@example.test', 'a'.repeat(256)])('omits unsafe, email, JWT, or SIN-shaped sso_correlation_id (%j)', async (unsafeValue) => {
      const service = createService();
      const unsafeRequest = await startSignin(service);
      provider.tokenResponse = async (nonce) => Response.json({ access_token: accessToken, token_type: 'Bearer', expires_in: 300, id_token: await createIdToken(nonce, { claims: { sso_correlation_id: unsafeValue } }) });
      provider.userinfoResponse = async () => new Response(await createEncryptedUserInfo({ sub: 'synthetic-subject' }), { status: 200, headers: { 'content-type': 'application/jwt' } });

      expect((await service.handleCallback(callbackArgs(unsafeRequest))).ssoCorrelationId).toBeUndefined();
    });

    it('rejects a callback when max_age was requested and auth_time is missing or stale', async () => {
      vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T12:00:00Z') });
      const nowSeconds = Math.floor(Temporal.Now.instant().epochMilliseconds / 1000);
      const service = createService({ AUTH_ISAMS_MAX_AGE_SECONDS: 600 });

      const missingAuthTimeRequest = await startSignin(service);
      provider.tokenResponse = async (nonce) => Response.json({ access_token: accessToken, token_type: 'Bearer', expires_in: 300, id_token: await createIdToken(nonce, { claims: { auth_time: undefined } }) });
      await expect(service.handleCallback(callbackArgs(missingAuthTimeRequest))).rejects.toMatchObject({
        errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_TOKEN_RESPONSE_INVALID,
      });

      const staleAuthTimeRequest = await startSignin(service);
      provider.tokenResponse = async (nonce) => Response.json({ access_token: accessToken, token_type: 'Bearer', expires_in: 300, id_token: await createIdToken(nonce, { claims: { auth_time: nowSeconds - 700 } }) });
      await expect(service.handleCallback(callbackArgs(staleAuthTimeRequest))).rejects.toMatchObject({
        errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_TOKEN_RESPONSE_INVALID,
      });

      // Within the configured 30s clock skew tolerance (600 + 20s) is accepted.
      const toleratedRequest = await startSignin(service);
      provider.tokenResponse = async (nonce) => Response.json({ access_token: accessToken, token_type: 'Bearer', expires_in: 300, id_token: await createIdToken(nonce, { claims: { auth_time: nowSeconds - 620 } }) });
      const result = await service.handleCallback(callbackArgs(toleratedRequest));
      expect(result.authTime).toBe((nowSeconds - 620) * 1000);
    });

    it.each([0, -10, 1.5])('rejects invalid expectedMaxAge (%s) before contacting the provider', async (invalidMaxAge) => {
      const service = createService();
      const request = await startSignin(service);
      httpClient.instrumentedFetch.mockClear();

      await expect(service.handleCallback(callbackArgs(request, { expectedMaxAge: invalidMaxAge }))).rejects.toMatchObject({
        errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_CALLBACK_INVALID,
        meta: { reason: 'max_age_invalid' },
      });
      expect(httpClient.instrumentedFetch).not.toHaveBeenCalled();
    });

    it('rejects a callback without a saved nonce before contacting the provider', async () => {
      const service = createService();
      const request = await startSignin(service);
      httpClient.instrumentedFetch.mockClear();

      await expect(service.handleCallback(callbackArgs(request, { expectedNonce: '' }))).rejects.toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_CALLBACK_INVALID, meta: { reason: 'nonce_missing' } });
      expect(httpClient.instrumentedFetch).not.toHaveBeenCalled();
    });

    it('rejects a redirect URI other than the registered one before contacting the provider', async () => {
      const service = createService();
      const request = await startSignin(service);
      httpClient.instrumentedFetch.mockClear();

      await expect(service.handleCallback(callbackArgs(request, { redirectUri: 'https://cdcp.example.test/auth/callback/raoidc' }))).rejects.toMatchObject({ errorCode: ErrorCodes.PLT_CONFIG_AUTH_PROVIDER_INVALID });
      expect(httpClient.instrumentedFetch).not.toHaveBeenCalled();
    });

    it('rejects a callback without a code', async () => {
      const service = createService();
      const request = await startSignin(service);

      await expect(service.handleCallback(callbackArgs(request, { requestUrl: callbackUrl(request.state, {}) }))).rejects.toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_CALLBACK_INVALID });
    });

    it('rejects a callback on a path other than the registered redirect URI', async () => {
      const service = createService();
      const request = await startSignin(service);
      const url = new URL(`https://cdcp.example.test/auth/callback/raoidc?code=${authCode}&state=${request.state}`);

      await expect(service.handleCallback(callbackArgs(request, { requestUrl: url }))).rejects.toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_CALLBACK_INVALID });
    });

    it('rejects a provider error response with only an allowlisted error code as its reason', async () => {
      const service = createService();
      const request = await startSignin(service);

      const error = await rejectionOf(service.handleCallback(callbackArgs(request, { requestUrl: callbackUrl(request.state, { error: 'access_denied', error_description: 'synthetic-provider-detail' }) })));

      expect(error).toBeInstanceOf(AppError);
      expect(error).toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_PROVIDER_ERROR });

      expect(error).toMatchObject({ meta: { reason: 'access_denied' } });
      expect(logger.warn).not.toHaveBeenCalled();
      expect(logger.error).not.toHaveBeenCalled();
      expectNoSensitiveValues(error, request);
    });

    it('rejects a wrong PKCE verifier through the provider', async () => {
      const service = createService();
      const request = await startSignin(service);
      const tampered = { ...request, codeVerifier: 'tampered-verifier-tampered-verifier-tampered-verifier' };

      const error = await rejectionOf(service.handleCallback(callbackArgs(tampered)));

      expect(error).toBeInstanceOf(AppError);
      expect(error).toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_TOKEN_EXCHANGE_FAILED });

      expect(error).toMatchObject({ meta: { reason: 'invalid_grant' } });
      expect(logger.warn).not.toHaveBeenCalled();
      expect(logger.error).not.toHaveBeenCalled();
      expectNoSensitiveValues(error, tampered);
    });

    it('rejects an ID token with a different nonce', async () => {
      const service = createService();
      const request = await startSignin(service);
      provider.nonce = 'other-nonce';

      const error = await rejectionOf(service.handleCallback(callbackArgs(request)));

      expect(error).toBeInstanceOf(AppError);
      expect(error).toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_TOKEN_RESPONSE_INVALID });

      expectNoSensitiveValues(error, request);
    });

    it.each<[string, IdTokenOptions]>([
      ['an invalid signature', { signingKey: attackerKeys.privateKey }],
      ['an unexpected issuer', { issuer: 'https://other.example.test/oauth2' }],
      ['an unexpected audience', { audience: 'other-client' }],
      ['an expired token', { expiresAt: Math.floor(Date.now() / 1000) - 600 }],
    ])('rejects an ID token with %s', async (_label, options) => {
      const service = createService();
      const request = await startSignin(service);
      provider.tokenResponse = async (nonce) => Response.json({ access_token: accessToken, token_type: 'Bearer', expires_in: 300, id_token: await createIdToken(nonce, options) });

      const error = await rejectionOf(service.handleCallback(callbackArgs(request)));

      expect(error).toBeInstanceOf(AppError);
      expect(error).toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_TOKEN_RESPONSE_INVALID });

      expectNoSensitiveValues(error, request);
    });

    it('honors configured AUTH_ISAMS_CLOCK_TOLERANCE_SECONDS on ID token expiration', async () => {
      vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T12:00:00Z') });
      const nowSeconds = Math.floor(Temporal.Now.instant().epochMilliseconds / 1000);
      const service = createService({ AUTH_ISAMS_CLOCK_TOLERANCE_SECONDS: 15 });

      const withinToleranceRequest = await startSignin(service);
      provider.tokenResponse = async (nonce) => Response.json({ access_token: accessToken, token_type: 'Bearer', expires_in: 300, id_token: await createIdToken(nonce, { expiresAt: nowSeconds - 10 }) });
      await expect(service.handleCallback(callbackArgs(withinToleranceRequest))).resolves.toMatchObject({ outcome: 'authenticated' });

      const beyondToleranceRequest = await startSignin(service);
      provider.tokenResponse = async (nonce) => Response.json({ access_token: accessToken, token_type: 'Bearer', expires_in: 300, id_token: await createIdToken(nonce, { expiresAt: nowSeconds - 20 }) });
      await expect(service.handleCallback(callbackArgs(beyondToleranceRequest))).rejects.toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_TOKEN_RESPONSE_INVALID });
    });

    it('passes configured AUTH_ISAMS_REQUEST_TIMEOUT_SECONDS to provider requests', async () => {
      const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
      const service = createService({ AUTH_ISAMS_REQUEST_TIMEOUT_SECONDS: 25 });
      const request = await startSignin(service);

      await service.handleCallback(callbackArgs(request));

      expect(timeoutSpy).toHaveBeenCalledWith(25_000);
    });

    it('rejects a token response without an ID token', async () => {
      const service = createService();
      const request = await startSignin(service);
      provider.tokenResponse = async () => await Promise.resolve(Response.json({ access_token: accessToken, token_type: 'Bearer', expires_in: 300 }));

      await expect(service.handleCallback(callbackArgs(request))).rejects.toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_TOKEN_RESPONSE_INVALID });
    });

    it.each([
      ['a server error page', () => new Response('<html>synthetic-provider-detail</html>', { status: 500, headers: { 'content-type': 'text/html' } })],
      ['a transport failure', async () => await Promise.reject(new Error('synthetic-provider-detail'))],
    ])('reports %s from the token endpoint as an exchange failure', async (_label, respond) => {
      const service = createService();
      const request = await startSignin(service);
      provider.tokenResponse = async () => await respond();

      const error = await rejectionOf(service.handleCallback(callbackArgs(request)));

      expect(error).toBeInstanceOf(AppError);
      expect(error).toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_TOKEN_EXCHANGE_FAILED });

      expectNoSensitiveValues(error, request);
    });
  });

  describe('verifyBackchannelLogoutToken', () => {
    it('verifies a valid logout_token, caches issuer JWKS, and refreshes once on key rotation', async () => {
      vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T12:00:00Z') });
      const nowSeconds = Math.floor(Temporal.Now.instant().epochMilliseconds / 1000);
      const service = createService({ AUTH_ISAMS_DISCOVERY_CACHE_TTL_SECONDS: 60 });

      let jwksFetches = 0;
      const rotatedKeys = generateKeyPairSync('rsa', {
        modulusLength: 2048,
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        publicKeyEncoding: { type: 'spki', format: 'pem' },
      });
      const rotatedJwk = { ...(await exportJWK(createPublicKey(rotatedKeys.publicKey))), kid: 'provider-key-2', use: 'sig', alg: 'RS256' };

      provider.jwksResponse = async () => {
        jwksFetches += 1;
        return await Promise.resolve(Response.json({ keys: jwksFetches === 1 ? [providerJwk] : [providerJwk, rotatedJwk] }));
      };

      const signLogout = async (kid: string, key: CryptoKey | ReturnType<typeof createPrivateKey>, jti: string) =>
        await new SignJWT({
          iss: issuer,
          aud: clientId,
          exp: nowSeconds + 300,
          iat: nowSeconds,
          jti,
          sid: 'sid-123',
          sub: 'synthetic-subject',
          events: { 'http://schemas.openid.net/event/backchannel-logout': {} },
        })
          .setProtectedHeader({ alg: 'RS256', kid, typ: 'logout+jwt' })
          .sign(key);

      const token1 = await signLogout(providerJwk.kid!, providerKeys.privateKey, 'jti-1');
      const token2 = await signLogout(providerJwk.kid!, providerKeys.privateKey, 'jti-2');
      const rotatedToken = await signLogout('provider-key-2', createPrivateKey(rotatedKeys.privateKey), 'jti-3');
      const unknownToken = await signLogout('unknown-kid', createPrivateKey(rotatedKeys.privateKey), 'jti-4');

      expect(Result.getOrThrow(await service.verifyBackchannelLogoutToken(token1))).toMatchObject({ jti: 'jti-1', sid: 'sid-123', sub: 'synthetic-subject' });
      expect(Result.getOrThrow(await service.verifyBackchannelLogoutToken(token2))).toMatchObject({ jti: 'jti-2', sid: 'sid-123', sub: 'synthetic-subject' });
      expect(jwksFetches).toBe(1);

      // Within the 30s cooldown, an unknown kid does not bust the JWKS cache.
      await expect(service.verifyBackchannelLogoutToken(unknownToken)).resolves.toEqual(Result.fail(new InvalidLogoutTokenError({ reason: 'ERR_JWKS_NO_MATCHING_KEY' })));
      expect(jwksFetches).toBe(1);

      // After the 30s cooldown elapses, unknown kid busts the JWKS cache once and succeeds against the rotated key.
      vi.advanceTimersByTime(31_000);
      expect(Result.getOrThrow(await service.verifyBackchannelLogoutToken(rotatedToken))).toMatchObject({ jti: 'jti-3', sid: 'sid-123', sub: 'synthetic-subject' });
      expect(jwksFetches).toBe(2);
    });

    it('returns InvalidLogoutTokenError immediately on malformed logout_token without contacting the provider', async () => {
      const service = createService();
      httpClient.instrumentedFetch.mockClear();

      await expect(service.verifyBackchannelLogoutToken('not-a-valid-jwt')).resolves.toEqual(Result.fail(new InvalidLogoutTokenError({ reason: 'logout_token_malformed' })));
      expect(httpClient.instrumentedFetch).not.toHaveBeenCalled();
    });

    it.each([
      ['non-200 JWKS status', async () => await Promise.resolve(new Response('unavailable', { status: 503 })), 'jwks_http_503'],
      ['invalid JWKS JSON', async () => await Promise.resolve(new Response('not-json', { status: 200 })), 'jwks_invalid_json'],
      ['empty JWKS keys', async () => await Promise.resolve(Response.json({ keys: [] })), 'jwks_invalid_shape'],
      ['invalid JWKS key entry', async () => await Promise.resolve(Response.json({ keys: ['not-an-object'] })), 'jwks_invalid_shape'],
    ])('returns LogoutTokenVerificationFailedError on %s', async (_label, respond, expectedReason) => {
      vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T12:00:00Z') });
      const nowSeconds = Math.floor(Temporal.Now.instant().epochMilliseconds / 1000);
      const service = createService();
      provider.jwksResponse = respond;

      const token = await new SignJWT({
        iss: issuer,
        aud: clientId,
        exp: nowSeconds + 300,
        iat: nowSeconds,
        jti: 'jti-err',
        sid: 'sid-123',
        events: { 'http://schemas.openid.net/event/backchannel-logout': {} },
      })
        .setProtectedHeader({ alg: 'RS256', kid: providerJwk.kid, typ: 'logout+jwt' })
        .sign(providerKeys.privateKey);

      await expect(service.verifyBackchannelLogoutToken(token)).resolves.toEqual(Result.fail(new LogoutTokenVerificationFailedError({ reason: expectedReason })));
    });
  });

  describe('refreshSession', () => {
    it('exchanges refresh_token with private_key_jwt and returns rotated tokens when auth_time matches', async () => {
      vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T12:00:00Z') });
      const nowSeconds = Math.floor(Temporal.Now.instant().epochMilliseconds / 1000);
      const service = createService();

      provider.refreshTokenResponse = async () =>
        Response.json({
          access_token: 'rotated-access-token',
          token_type: 'Bearer',
          expires_in: 600,
          refresh_token: 'rotated-refresh-token',
          id_token: await createIdToken('ignored-on-refresh', { claims: { auth_time: nowSeconds - 120 }, expiresAt: nowSeconds + 3600 }),
        });

      const result = await service.refreshSession({
        refreshToken: Redacted.make('initial-refresh-token'),
        expectedSubject: 'synthetic-subject',
        expectedAuthTime: (nowSeconds - 120) * 1000,
      });

      expect(Result.getOrThrow(result)).toMatchObject({
        accessToken: 'rotated-access-token',
        accessTokenExpiresAt: (nowSeconds + 600) * 1000,
        authTime: (nowSeconds - 120) * 1000,
        idTokenExpiresAt: (nowSeconds + 3600) * 1000,
        refreshToken: 'rotated-refresh-token',
      });

      const [body] = provider.tokenRequests;
      expect(body?.get('grant_type')).toBe('refresh_token');
      expect(body?.get('refresh_token')).toBe('initial-refresh-token');
      expect(body?.get('client_assertion_type')).toBe('urn:ietf:params:oauth:client-assertion-type:jwt-bearer');
    });

    it('keeps session active when refreshed ID token omits auth_time', async () => {
      vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T12:00:00Z') });
      const nowSeconds = Math.floor(Temporal.Now.instant().epochMilliseconds / 1000);
      const service = createService();

      provider.refreshTokenResponse = async () =>
        Response.json({
          access_token: 'rotated-access-token',
          token_type: 'Bearer',
          expires_in: 600,
          refresh_token: 'rotated-refresh-token',
          id_token: await createIdToken('ignored-on-refresh', { claims: { auth_time: undefined }, expiresAt: nowSeconds + 3600 }),
        });

      const result = await service.refreshSession({
        refreshToken: Redacted.make('initial-refresh-token'),
        expectedSubject: 'synthetic-subject',
        expectedAuthTime: (nowSeconds - 120) * 1000,
      });

      expect(Result.getOrThrow(result)).toMatchObject({
        accessToken: 'rotated-access-token',
        refreshToken: 'rotated-refresh-token',
      });
      expect(Result.getOrThrow(result).authTime).toBeUndefined();
      expect(logger.warn).toHaveBeenCalledWith('Refreshed ID token omitted auth_time; preserving original auth_time');
    });

    it('returns RefreshTokenInvalidGrantError on invalid_grant and distinguishes fatal 400/401 from transient 5xx errors', async () => {
      const service = createService();
      provider.refreshTokenResponse = async () => await Promise.resolve(Response.json({ error: 'invalid_grant' }, { status: 400 }));

      await expect(
        service.refreshSession({
          refreshToken: Redacted.make('expired-refresh-token'),
          expectedSubject: 'synthetic-subject',
        }),
      ).resolves.toEqual(Result.fail(new RefreshTokenInvalidGrantError()));

      provider.refreshTokenResponse = async () => await Promise.resolve(Response.json({ error: 'invalid_request' }, { status: 400 }));
      await expect(
        service.refreshSession({
          refreshToken: Redacted.make('bad-request-token'),
          expectedSubject: 'synthetic-subject',
        }),
      ).resolves.toEqual(Result.fail(new RefreshTokenFailedError({ reason: 'invalid_request', fatal: true })));

      provider.refreshTokenResponse = async () => await Promise.resolve(new Response('unauthorized', { status: 401, headers: { 'www-authenticate': 'Bearer error="invalid_client"' } }));
      await expect(
        service.refreshSession({
          refreshToken: Redacted.make('www-auth-token'),
          expectedSubject: 'synthetic-subject',
        }),
      ).resolves.toEqual(Result.fail(new RefreshTokenFailedError({ reason: 'http_401', fatal: true })));

      provider.refreshTokenResponse = async () => await Promise.resolve(new Response('bad request', { status: 400 }));
      await expect(
        service.refreshSession({
          refreshToken: Redacted.make('non-json-400-token'),
          expectedSubject: 'synthetic-subject',
        }),
      ).resolves.toEqual(Result.fail(new RefreshTokenFailedError({ reason: 'OAUTH_RESPONSE_IS_NOT_JSON', fatal: true })));

      provider.refreshTokenResponse = async () => await Promise.resolve(Response.json({ error: 'temporarily_unavailable' }, { status: 503 }));
      const transientResult = await service.refreshSession({
        refreshToken: Redacted.make('transient-token'),
        expectedSubject: 'synthetic-subject',
      });
      assert(Result.isFailure(transientResult));
      expect(transientResult.failure).toMatchObject({ _tag: 'RefreshTokenFailedError', fatal: false });
    });

    it('rejects a refreshed ID token whose subject mismatches or whose auth_time changes in either direction', async () => {
      vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T12:00:00Z') });
      const nowSeconds = Math.floor(Temporal.Now.instant().epochMilliseconds / 1000);
      const service = createService();

      provider.refreshTokenResponse = async () =>
        Response.json({
          access_token: 'rotated-access-token',
          token_type: 'Bearer',
          expires_in: 600,
          id_token: await createIdToken('ignored', { claims: { sub: 'other-subject' } }),
        });

      await expect(
        service.refreshSession({
          refreshToken: Redacted.make('refresh-token'),
          expectedSubject: 'other-expected-subject',
        }),
      ).resolves.toEqual(Result.fail(new RefreshTokenFailedError({ reason: 'id_token_subject_mismatch', fatal: true })));

      provider.refreshTokenResponse = async () =>
        Response.json({
          access_token: 'rotated-access-token',
          token_type: 'Bearer',
          expires_in: 600,
          id_token: await createIdToken('ignored', { claims: { auth_time: nowSeconds - 500 } }),
        });

      await expect(
        service.refreshSession({
          refreshToken: Redacted.make('refresh-token'),
          expectedSubject: 'synthetic-subject',
          expectedAuthTime: (nowSeconds - 100) * 1000,
        }),
      ).resolves.toEqual(Result.fail(new RefreshTokenFailedError({ reason: 'id_token_auth_time_mismatch', fatal: true })));

      provider.refreshTokenResponse = async () =>
        Response.json({
          access_token: 'rotated-access-token',
          token_type: 'Bearer',
          expires_in: 600,
          id_token: await createIdToken('ignored', { claims: { auth_time: nowSeconds - 50 } }),
        });

      await expect(
        service.refreshSession({
          refreshToken: Redacted.make('refresh-token'),
          expectedSubject: 'synthetic-subject',
          expectedAuthTime: (nowSeconds - 100) * 1000,
        }),
      ).resolves.toEqual(Result.fail(new RefreshTokenFailedError({ reason: 'id_token_auth_time_mismatch', fatal: true })));
    });
  });
});

describe('IsamsAuthClientConfig', () => {
  it('requires the oidc provider', () => {
    expect(
      () =>
        new IsamsAuthClientConfig({
          HTTP_PROXY_URL: undefined,
          AUTH_PROVIDER: 'raoidc',
          AUTH_JWT_PRIVATE_KEY: Redacted.make(clientKeys.privateKey),
          AUTH_LOGOUT_REDIRECT_URL: 'https://auth.example.test/logout',
          AUTH_RAOIDC_BASE_URL: 'https://auth.example.test',
          AUTH_RAOIDC_CLIENT_ID: 'client',
          AUTH_RAOIDC_METADATA_CACHE_TTL_SECONDS: 600,
        }),
    ).toThrow(expect.objectContaining({ errorCode: ErrorCodes.PLT_CONFIG_AUTH_PROVIDER_INVALID }));
  });
});
