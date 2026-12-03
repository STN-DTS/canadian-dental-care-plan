import { RouterContextProvider } from 'react-router';

import { Redacted } from 'effect';
import { SignJWT, decodeProtectedHeader, exportJWK, generateKeyPair, jwtVerify } from 'jose';
import type { JWTPayload } from 'jose';
import { createHash, createPublicKey, generateKeyPairSync } from 'node:crypto';
import { inspect } from 'node:util';
import { Response } from 'undici';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { HandleCallbackArgs, SigninRequest } from '~/.server/auth/auth-service';
import { DefaultOpenIdService } from '~/.server/auth/openid-service';
import { OpenIdServiceConfig } from '~/.server/auth/openid-service-config';
import type { ServerConfig } from '~/.server/configs';
import { correlationIdContext } from '~/.server/context/correlation-context';
import type { HttpClient } from '~/.server/http';
import type { Logger } from '~/.server/logging';
import { contextStorageMiddleware } from '~/.server/middlewares/context-storage';
import { AppError } from '~/errors/app-error';
import { ErrorCodes } from '~/errors/error-codes';

const logger = vi.hoisted(() => ({ trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn() }));

vi.mock(import('~/.server/logging'), async (importOriginal) => ({
  ...(await importOriginal()),
  createLogger: () => logger as unknown as Logger,
}));

const issuer = 'https://isams.example.test/oauth2';
const clientId = 'cdcp-isams-client';
const keyId = 'cdcp-isams-test';
const redirectUri = 'https://cdcp.example.test/auth/callback/oidc';
const proxyUrl = 'http://proxy.example.test:3128';
const authorizationEndpoint = `${issuer}/authorize`;
const tokenEndpoint = `${issuer}/token`;
const jwksUri = `${issuer}/jwks`;
const authCode = 'synthetic-authorization-code';
const accessToken = 'synthetic-access-token';

const clientKeys = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const providerKeys = await generateKeyPair('RS256');
const attackerKeys = await generateKeyPair('RS256');
const providerJwk = { ...(await exportJWK(providerKeys.publicKey)), kid: 'provider-key', alg: 'RS256', use: 'sig' };

type OidcServerConfig = Pick<ServerConfig, 'HTTP_PROXY_URL'> & {
  AUTH_PROVIDER: 'oidc';
  AUTH_OIDC_ISSUER_URL: string;
  AUTH_OIDC_CLIENT_ID: string;
  AUTH_OIDC_REDIRECT_URI: string;
  AUTH_JWT_PRIVATE_KEY: Redacted.Redacted<string>;
  AUTH_OIDC_PRIVATE_KEY_ID: string;
  AUTH_OIDC_CLIENT_ASSERTION_AUDIENCE: 'token-endpoint' | 'issuer';
};

function createConfig(overrides: Partial<OidcServerConfig> = {}): OpenIdServiceConfig {
  return new OpenIdServiceConfig({
    HTTP_PROXY_URL: proxyUrl,
    AUTH_PROVIDER: 'oidc',
    AUTH_OIDC_ISSUER_URL: issuer,
    AUTH_OIDC_CLIENT_ID: clientId,
    AUTH_OIDC_REDIRECT_URI: redirectUri,
    AUTH_JWT_PRIVATE_KEY: Redacted.make(clientKeys.privateKey),
    AUTH_OIDC_PRIVATE_KEY_ID: keyId,
    AUTH_OIDC_CLIENT_ASSERTION_AUDIENCE: 'token-endpoint',
    ...overrides,
  });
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
  return await new SignJWT({ nonce, ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: providerJwk.kid })
    .setIssuer(tokenIssuer)
    .setAudience(audience)
    .setSubject('synthetic-subject')
    .setIssuedAt(now)
    .setExpirationTime(expiresAt ?? now + 300)
    .sign(signingKey);
}

/**
 * A fake provider: serves discovery and JWKS, and implements the token endpoint, which checks the PKCE verifier
 * against the challenge sent at authorization.
 */
class FakeProvider {
  codeChallenge?: string;
  tokenRequests: URLSearchParams[] = [];
  discovery = (): Response =>
    Response.json({ issuer, authorization_endpoint: authorizationEndpoint, token_endpoint: tokenEndpoint, jwks_uri: jwksUri, response_types_supported: ['code'], subject_types_supported: ['public'], id_token_signing_alg_values_supported: ['RS256'] });
  tokenResponse = async (nonce: string): Promise<Response> => Response.json({ access_token: accessToken, token_type: 'Bearer', expires_in: 300, id_token: await createIdToken(nonce) });
  nonce?: string;

  readonly fetch: HttpClient['instrumentedFetch'] = async (_metricPrefix, input, options) => {
    const url = String(input);

    if (url === `${issuer}/.well-known/openid-configuration`) {
      return this.discovery();
    }

    if (url === jwksUri) {
      return Response.json({ keys: [providerJwk] });
    }

    if (url === tokenEndpoint && options?.method === 'POST') {
      const body = new URLSearchParams(options.body as string | URLSearchParams);
      this.tokenRequests.push(body);
      const verifier = body.get('code_verifier') ?? '';

      if (createHash('sha256').update(verifier).digest('base64url') !== this.codeChallenge) {
        return Response.json({ error: 'invalid_grant', error_description: `synthetic-provider-detail ${verifier}` }, { status: 400 });
      }

      return await this.tokenResponse(this.nonce ?? '');
    }

    return new Response('not found', { status: 404 });
  };
}

function callbackUrl(state: string, params: Record<string, string> = { code: authCode }) {
  return new URL(`${redirectUri}?${new URLSearchParams({ ...params, state })}`);
}

/** The callback arguments the auth route passes for a sign-in request, with optional overrides. */
function callbackArgs(request: SigninRequest, overrides: Partial<HandleCallbackArgs> = {}): HandleCallbackArgs {
  return { requestUrl: callbackUrl(request.state), codeVerifier: request.codeVerifier, expectedState: request.state, expectedNonce: request.nonce, redirectUri, ...overrides };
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

  for (const secret of [authCode, accessToken, request.codeVerifier, request.nonce ?? 'nonce-missing', request.state, 'PRIVATE KEY', 'synthetic-subject', 'synthetic-provider-detail']) {
    expect(exposed).not.toContain(secret);
  }
}

describe('DefaultOpenIdService', () => {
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
    return new DefaultOpenIdService(createConfig(overrides), httpClient);
  }

  async function startSignin(service: DefaultOpenIdService) {
    const request = await service.generateSigninRequest(redirectUri);
    provider.codeChallenge = request.authUrl.searchParams.get('code_challenge') ?? undefined;
    provider.nonce = request.nonce;
    return request;
  }

  describe('generateSigninRequest', () => {
    it('uses the discovered authorization endpoint with S256 PKCE, state, nonce and the exact redirect URI', async () => {
      const { authUrl, codeVerifier, nonce, state } = await createService().generateSigninRequest(redirectUri);

      expect(`${authUrl.origin}${authUrl.pathname}`).toBe(authorizationEndpoint);
      expect(Object.fromEntries(authUrl.searchParams)).toEqual({
        client_id: clientId,
        response_type: 'code',
        redirect_uri: redirectUri,
        scope: 'openid',
        code_challenge: createHash('sha256').update(codeVerifier).digest('base64url'),
        code_challenge_method: 'S256',
        state,
        nonce,
      });
    });

    it('rejects a redirect URI other than the registered one without contacting the provider', async () => {
      await expect(createService().generateSigninRequest('https://cdcp.example.test/auth/callback/raoidc')).rejects.toMatchObject({ errorCode: ErrorCodes.PLT_CONFIG_AUTH_PROVIDER_INVALID, meta: { reason: 'redirect_uri_not_registered' } });

      expect(httpClient.instrumentedFetch).not.toHaveBeenCalled();
    });

    it('creates fresh correlation values for each attempt', async () => {
      const service = createService();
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

    it('does not provide RP-initiated logout', () => {
      expect(() => createService().generateSignoutRequest()).toThrow(expect.objectContaining({ errorCode: ErrorCodes.PLT_CONFIG_AUTH_PROVIDER_NOT_IMPLEMENTED }));
    });

    it('fails when discovery is unavailable', async () => {
      provider.discovery = () => new Response('unavailable', { status: 503 });

      await expect(createService().generateSigninRequest(redirectUri)).rejects.toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_DISCOVERY_FAILED, httpStatusCode: 502, meta: { reason: expect.stringMatching(/^OAUTH_/) } });

      // The auth route owns the failure log; the service leaves only a debug breadcrumb.
      expect(logger.debug).toHaveBeenCalledWith('OIDC connectivity check failed', expect.objectContaining({ 'error.type': expect.stringMatching(/^OAUTH_/) }));
      expect(logger.warn).not.toHaveBeenCalled();
      expect(logger.error).not.toHaveBeenCalled();
    });

    it.each([
      ['is missing', undefined, 'OAUTH_MISSING_SERVER_METADATA'],
      ['is not HTTPS', 'http://isams.example.test/oauth2/authorize', 'OAUTH_HTTP_REQUEST_FORBIDDEN'],
    ])('fails as a discovery error when the authorization endpoint %s', async (_label, endpoint, reason) => {
      const metadata = (await provider.discovery().json()) as Record<string, unknown>;
      provider.discovery = () => Response.json({ ...metadata, authorization_endpoint: endpoint });

      await expect(createService().generateSigninRequest(redirectUri)).rejects.toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_DISCOVERY_FAILED, httpStatusCode: 502, meta: { reason } });
    });

    it('fails when the discovered issuer does not match the configured issuer', async () => {
      const original = provider.discovery();
      const metadata = (await original.json()) as Record<string, unknown>;
      provider.discovery = () => Response.json({ ...metadata, issuer: 'https://other.example.test/oauth2' });

      await expect(createService().generateSigninRequest(redirectUri)).rejects.toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_DISCOVERY_FAILED });
    });
  });

  describe('handleCallback', () => {
    it('returns a verified connectivity result without tokens or claims', async () => {
      const service = createService();
      const request = await startSignin(service);

      const result = await service.handleCallback(callbackArgs(request));

      expect(result).toEqual({ outcome: 'connectivity-verified', authenticated: false, issuer });
      expect(JSON.stringify(result)).not.toContain(accessToken);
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
      expect(decodeProtectedHeader(assertion)).toEqual({ alg: 'RS256', kid: keyId });
      const { payload } = await jwtVerify(assertion, createPublicKey(clientKeys.publicKey), { algorithms: ['RS256'], audience: tokenEndpoint, issuer: clientId, subject: clientId });
      expect(payload.jti).toEqual(expect.any(String));
    });

    it('uses the issuer as the assertion audience when configured', async () => {
      const service = createService({ AUTH_OIDC_CLIENT_ASSERTION_AUDIENCE: 'issuer' });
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
      expect(error).toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_CALLBACK_INVALID });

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

      expect(error).toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_CALLBACK_INVALID, correlationId: 'request-correlation-id' });
    });

    it('rejects a duplicated state parameter', async () => {
      const service = createService();
      const request = await startSignin(service);
      const url = callbackUrl(request.state);
      url.searchParams.append('state', request.state);

      await expect(service.handleCallback(callbackArgs(request, { requestUrl: url }))).rejects.toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_CALLBACK_INVALID, meta: { reason: 'state_missing_mismatched_or_duplicated' } });
    });

    it('rejects a callback without a saved nonce before contacting the provider', async () => {
      const service = createService();
      const request = await startSignin(service);
      httpClient.instrumentedFetch.mockClear();

      await expect(service.handleCallback(callbackArgs(request, { expectedNonce: undefined }))).rejects.toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_CALLBACK_INVALID, meta: { reason: 'nonce_missing' } });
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
});

describe('OpenIdServiceConfig', () => {
  it('requires the oidc provider', () => {
    expect(
      () =>
        new OpenIdServiceConfig({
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
