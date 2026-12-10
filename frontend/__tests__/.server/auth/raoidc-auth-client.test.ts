import type { redirect } from 'react-router';

import { Redacted, Result } from 'effect';
import type { JWTPayload } from 'jose';
import { subtle } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { MockProxy } from 'vitest-mock-extended';

import type { AuthClient } from '~/.server/auth/auth-client';
import { BackchannelLogoutUnsupportedError, RefreshSessionUnsupportedError } from '~/.server/auth/auth-client';
import { RaoidcAuthClient } from '~/.server/auth/raoidc-auth-client';
import { RaoidcAuthClientConfig } from '~/.server/auth/raoidc-auth-client-config';
import type { HttpClient } from '~/.server/http';
import { generateCryptoKey, generateJwkId } from '~/.server/utils/crypto-utils';
import type { IdToken, JWKSet, ServerMetadata, UserinfoToken } from '~/.server/utils/raoidc-utils';
import { fetchAccessToken, fetchServerMetadata, fetchUserInfo, generateAuthorizationRequest, generateCodeChallenge, generateRandomNonce, generateRandomState } from '~/.server/utils/raoidc-utils';
import { ErrorCodes } from '~/errors/error-codes';
import { expandTemplate } from '~/utils/string-utils';

import { createTestCacheFactory } from '../caching/fixtures/test-cache-factory';
import type { TestCacheFactory } from '../caching/fixtures/test-cache-factory';

vi.mock(import('node:crypto'), async (importOriginal) => {
  const actual = await importOriginal();
  const { mockDeep } = await import('vitest-mock-extended');
  return { ...actual, subtle: mockDeep<typeof actual.subtle>() };
});

vi.mock(import('react-router'), async (importOriginal) => {
  const { createContext } = await importOriginal();
  return {
    createContext,
    redirect: vi.fn<typeof redirect>().mockImplementation((to) => new Response(`MockedRedirect(${to})`)),
  };
});

vi.mock(import('~/.server/utils/crypto-utils'));
vi.mock(import('~/.server/utils/raoidc-utils'));
vi.mock(import('~/utils/string-utils'));

describe('RaoidcAuthClient', () => {
  const mockServerConfig: ConstructorParameters<typeof RaoidcAuthClientConfig>[0] = {
    AUTH_PROVIDER: 'raoidc',
    AUTH_RAOIDC_BASE_URL: 'https://example.com/auth',
    AUTH_RAOIDC_CLIENT_ID: 'mock_client_id',
    AUTH_RAOIDC_METADATA_CACHE_TTL_SECONDS: 10,
    AUTH_JWT_PRIVATE_KEY: Redacted.make('mock_private_key'),
    AUTH_JWT_PUBLIC_KEY: 'mock_public_key',
    AUTH_LOGOUT_REDIRECT_URL: 'https://example.com/auth/logout',
    HTTP_PROXY_URL: 'https://example.com/proxy',
  };

  let mockHttpClient: MockProxy<HttpClient>;
  let service: AuthClient;
  let cacheFactory: TestCacheFactory;

  beforeEach(() => {
    cacheFactory = createTestCacheFactory();
    mockHttpClient = mock<HttpClient>();
    service = new RaoidcAuthClient(new RaoidcAuthClientConfig(mockServerConfig), mockHttpClient, cacheFactory);
  });

  afterEach(async () => {
    await cacheFactory.close();
    vi.resetAllMocks();
    vi.clearAllMocks();
  });

  describe('metadata cache', () => {
    beforeEach(() => {
      vi.useFakeTimers({ now: Temporal.Instant.from('2026-11-25T00:00:00Z') });
      vi.mocked(generateCodeChallenge).mockReturnValue({ codeChallenge: 'challenge', codeVerifier: 'verifier' });
      vi.mocked(fetchServerMetadata).mockResolvedValue({
        serverMetadata: {
          authorization_endpoint: 'https://example.com/authorize',
          issuer: 'https://example.com',
          jwks_uri: 'https://example.com/jwks',
          token_endpoint: 'https://example.com/token',
          userinfo_endpoint: 'https://example.com/userinfo',
        },
        jwkSet: { keys: [] },
      });
    });

    it('reuses metadata and refreshes it after the configured TTL', async () => {
      await service.generateSigninRequest('https://example.com/callback');
      await vi.advanceTimersByTimeAsync(9999);
      await service.generateSigninRequest('https://example.com/other-callback');
      expect(fetchServerMetadata).toHaveBeenCalledOnce();
      expect(generateCodeChallenge).toHaveBeenCalledTimes(2);

      await vi.advanceTimersByTimeAsync(2);
      await service.generateSigninRequest('https://example.com/callback');
      expect(fetchServerMetadata).toHaveBeenCalledTimes(2);
    });

    it('retries metadata retrieval after a failure without replacing the error', async () => {
      const error = new Error('Synthetic metadata failure');
      vi.mocked(fetchServerMetadata).mockRejectedValueOnce(error);
      await expect(service.generateSigninRequest('https://example.com/callback')).rejects.toBe(error);
      await service.generateSigninRequest('https://example.com/callback');
      expect(fetchServerMetadata).toHaveBeenCalledTimes(2);
    });

    it('keys metadata by the authorization server URL', async () => {
      await service.generateSigninRequest('https://example.com/callback');
      const otherService = new RaoidcAuthClient(new RaoidcAuthClientConfig({ ...mockServerConfig, AUTH_RAOIDC_BASE_URL: 'https://example.com/other-auth' }), mockHttpClient, cacheFactory);
      await otherService.generateSigninRequest('https://example.com/callback');
      expect(fetchServerMetadata).toHaveBeenCalledTimes(2);
    });
  });

  describe('generateSigninRequest', () => {
    it('should generate a signin request', async () => {
      const mockCodeChallenge = 'mock_code_challenge';
      const mockCodeVerifier = 'mock_code_verifier';
      const mockNonce = 'mock_nonce';
      const mockState = 'mock_state';
      const mockAuthUrl = new URL('https://example.com/auth/auth');
      const mockServerMetadata = mock<ServerMetadata>({ authorization_endpoint: mockAuthUrl.href });
      const mockJwkSet = mock<JWKSet>();

      vi.mocked(generateCodeChallenge).mockReturnValue({ codeChallenge: mockCodeChallenge, codeVerifier: mockCodeVerifier });
      vi.mocked(generateRandomNonce).mockReturnValue(mockNonce);
      vi.mocked(generateRandomState).mockReturnValue(mockState);
      vi.mocked(fetchServerMetadata).mockResolvedValue({ serverMetadata: mockServerMetadata, jwkSet: mockJwkSet });
      vi.mocked(generateAuthorizationRequest).mockReturnValue(mockAuthUrl);

      const redirectUri = 'mock_redirect_uri';

      const result = await service.generateSigninRequest(redirectUri);

      expect(generateAuthorizationRequest).toHaveBeenCalledWith(mockAuthUrl.href, mockServerConfig.AUTH_RAOIDC_CLIENT_ID, mockCodeChallenge, redirectUri, 'openid profile', mockState, mockNonce);
      expect(result).toEqual({ authUrl: mockAuthUrl, codeVerifier: mockCodeVerifier, nonce: mockNonce, state: mockState });
    });
  });

  describe('generateSignoutRequest', () => {
    it('should generate a signout request', async () => {
      const sessionId = 'mock_session_id';
      const locale: AppLocale = 'en';
      const expectedSignoutUrl = 'mock_signout_url';

      vi.mocked(expandTemplate).mockReturnValue(expectedSignoutUrl);

      const signoutUrl = await service.generateSignoutRequest({ provider: 'raoidc', sessionId, locale });

      expect(expandTemplate).toHaveBeenCalledWith(mockServerConfig.AUTH_LOGOUT_REDIRECT_URL, { clientId: mockServerConfig.AUTH_RAOIDC_CLIENT_ID, sharedSessionId: sessionId, uiLocales: locale });
      expect(signoutUrl).toBe(expectedSignoutUrl);
    });

    it('rejects sign-out args for another provider', async () => {
      await expect(service.generateSignoutRequest({ provider: 'isams', locale: 'en' })).rejects.toMatchObject({
        errorCode: ErrorCodes.PLT_CONFIG_AUTH_PROVIDER_INVALID,
      });
    });
  });

  describe('getJwks', () => {
    it('returns the legacy single-key RAOIDC public JWK', async () => {
      const mockPublicKey = mock<CryptoKey>();
      const exportedJwk: JsonWebKey = { kty: 'RSA', n: 'mock-modulus', e: 'AQAB' };
      vi.mocked(generateCryptoKey).mockResolvedValueOnce(mockPublicKey);
      vi.mocked(subtle.exportKey).mockResolvedValueOnce(exportedJwk);
      vi.mocked(generateJwkId).mockReturnValueOnce('mock-kid');

      const jwks = await service.getJwks();

      expect(generateCryptoKey).toHaveBeenCalledWith(mockServerConfig.AUTH_JWT_PUBLIC_KEY, 'encrypt');
      expect(subtle.exportKey).toHaveBeenCalledWith('jwk', mockPublicKey);
      expect(jwks).toEqual({ keys: [{ ...exportedJwk, kid: 'mock-kid' }] });
    });
  });

  describe('verifyBackchannelLogoutToken', () => {
    it('returns BackchannelLogoutUnsupportedError failure Result', async () => {
      await expect(service.verifyBackchannelLogoutToken('logout-token')).resolves.toEqual(Result.fail(new BackchannelLogoutUnsupportedError()));
    });
  });

  describe('refreshSession', () => {
    it('returns RefreshSessionUnsupportedError failure Result', async () => {
      await expect(service.refreshSession({ refreshToken: Redacted.make('token'), expectedSubject: 'sub' })).resolves.toEqual(Result.fail(new RefreshSessionUnsupportedError()));
    });
  });

  describe('handleCallback', () => {
    it('should handle a callback', async () => {
      // Implementation for handleCallback test
      const mockRequestUrl = new URL('http://localhost?code=mock_auth_code&state=mock_state');
      const codeVerifier = 'mock_code_verifier';
      const expectedNonce = 'mock_nonce';
      const expectedState = 'mock_state';
      const redirectUri = 'mock_redirect_uri';
      const mockAccessToken = 'mock_access_token';
      const mockIdToken = mock<IdToken & JWTPayload>({ nonce: expectedNonce });
      const mockUserInfoToken = mock<UserinfoToken & JWTPayload>();
      const mockPrivateDecryptionKey = mock<CryptoKey>();
      const mockPrivateSigningKey = mock<CryptoKey>();
      const mockPrivateKeyId = 'mock_private_key_id';
      const mockServerMetadata = mock<ServerMetadata>();
      const mockJwkSet = mock<JWKSet>();

      vi.mocked(generateCryptoKey).mockResolvedValueOnce(mockPrivateDecryptionKey).mockResolvedValueOnce(mockPrivateSigningKey);
      vi.mocked(subtle.exportKey).mockImplementationOnce(async () => {
        const json = { name: 'Pankaj', age: 20 };
        const jsonString = JSON.stringify(json);
        const arrayBuffer = new TextEncoder().encode(jsonString).buffer;
        return await Promise.resolve(arrayBuffer);
      });
      vi.mocked(generateJwkId).mockReturnValue(mockPrivateKeyId);
      vi.mocked(fetchServerMetadata).mockResolvedValue({ serverMetadata: mockServerMetadata, jwkSet: mockJwkSet });
      vi.mocked(fetchAccessToken).mockResolvedValue({ accessToken: mockAccessToken, idToken: mockIdToken });
      vi.mocked(fetchUserInfo).mockResolvedValue(mockUserInfoToken);

      const result = await service.handleCallback({ requestUrl: mockRequestUrl, codeVerifier, expectedNonce, expectedState, redirectUri });

      expect(result).toEqual({ outcome: 'authenticated', provider: 'raoidc', accessToken: mockAccessToken, idToken: mockIdToken, userInfoToken: mockUserInfoToken });
    });

    it('should handle a callback with nonce mismatch', async () => {
      const mockRequestUrl = new URL('http://localhost?code=mock_auth_code&state=mock_state');
      const codeVerifier = 'mock_code_verifier';
      const expectedNonce = 'mock_nonce';
      const expectedState = 'mock_state';
      const redirectUri = 'mock_redirect_uri';
      const mockAccessToken = 'mock_access_token';
      const mockIdToken = mock<IdToken & JWTPayload>({ nonce: 'wrong_nonce' });
      const mockPrivateDecryptionKey = mock<CryptoKey>();
      const mockPrivateSigningKey = mock<CryptoKey>();
      const mockServerMetadata = mock<ServerMetadata>();
      const mockJwkSet = mock<JWKSet>();

      vi.mocked(generateCryptoKey).mockResolvedValueOnce(mockPrivateDecryptionKey).mockResolvedValueOnce(mockPrivateSigningKey);
      vi.mocked(subtle.exportKey).mockResolvedValueOnce(new TextEncoder().encode('{}').buffer);
      vi.mocked(generateJwkId).mockReturnValue('mock_private_key_id');
      vi.mocked(fetchServerMetadata).mockResolvedValue({ serverMetadata: mockServerMetadata, jwkSet: mockJwkSet });
      vi.mocked(fetchAccessToken).mockResolvedValue({ accessToken: mockAccessToken, idToken: mockIdToken });

      await expect(service.handleCallback({ requestUrl: mockRequestUrl, codeVerifier, expectedNonce, expectedState, redirectUri })).rejects.toMatchObject({
        errorCode: ErrorCodes.AUTH_OIDC_CALLBACK_NONCE_MISMATCH,
        message: 'Callback ID token nonce differs from expected nonce.',
      });
      expect(fetchUserInfo).not.toHaveBeenCalled();
    });

    it('should handle a callback with error parameter', async () => {
      const mockRequestUrl = new URL('http://localhost?error=mock_error&state=mock_state');
      const codeVerifier = 'mock_code_verifier';
      const expectedState = 'mock_state';
      const redirectUri = 'mock_redirect_uri';

      await expect(service.handleCallback({ requestUrl: mockRequestUrl, codeVerifier, expectedNonce: 'mock_nonce', expectedState, redirectUri })).rejects.toMatchObject({
        errorCode: ErrorCodes.AUTH_OIDC_CALLBACK_PROVIDER_ERROR,
        message: 'Provider error parameter in callback.',
      });
    });

    it('should handle a callback with missing authorization code', async () => {
      const mockRequestUrl = new URL('http://localhost?state=mock_state');
      const codeVerifier = 'mock_code_verifier';
      const expectedState = 'mock_state';
      const redirectUri = 'mock_redirect_uri';

      await expect(service.handleCallback({ requestUrl: mockRequestUrl, codeVerifier, expectedNonce: 'mock_nonce', expectedState, redirectUri })).rejects.toMatchObject({
        errorCode: ErrorCodes.AUTH_OIDC_CALLBACK_CODE_MISSING,
        message: 'Callback lacks authorization code.',
      });
    });

    it('should handle a callback with state mismatch', async () => {
      const mockRequestUrl = new URL('http://localhost?code=mock_auth_code&state=wrong_state');
      const codeVerifier = 'mock_code_verifier';
      const expectedState = 'mock_state';
      const redirectUri = 'mock_redirect_uri';

      await expect(service.handleCallback({ requestUrl: mockRequestUrl, codeVerifier, expectedNonce: 'mock_nonce', expectedState, redirectUri })).rejects.toMatchObject({
        errorCode: ErrorCodes.AUTH_OIDC_CALLBACK_STATE_MISMATCH,
        message: 'Callback state differs from expected state.',
      });
    });
  });
});

describe('RaoidcAuthClientConfig', () => {
  it('requires the raoidc provider', () => {
    expect(
      () =>
        new RaoidcAuthClientConfig({
          AUTH_PROVIDER: 'isams',
          AUTH_ISAMS_ISSUER_URL: 'https://isams.example.test/oauth2',
          AUTH_ISAMS_DISCOVERY_CACHE_TTL_SECONDS: 0,
          AUTH_ISAMS_CLIENT_ID: 'client',
          AUTH_JWT_PRIVATE_KEY: Redacted.make('private-key'),
          AUTH_JWT_PUBLIC_KEY: 'public-key',
          AUTH_ISAMS_SIGNING_KEY_ID: 'kid',
          AUTH_ISAMS_ENCRYPTION_PRIVATE_KEY: Redacted.make('encryption-private-key'),
          AUTH_ISAMS_SCOPE: 'openid profile email',
          AUTH_ISAMS_CLIENT_ASSERTION_AUDIENCE: 'token-endpoint',
          AUTH_ISAMS_MAX_AGE_SECONDS: 1200,
          AUTH_ISAMS_REQUEST_TIMEOUT_SECONDS: 10,
          AUTH_ISAMS_CLOCK_TOLERANCE_SECONDS: 30,
          AUTH_ISAMS_SESSION_MAX_LIFETIME_SECONDS: 43_200,
          AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_EN: 'https://www.canada.ca/en/employment-social-development/services/my-account/logout.html',
          AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_FR: 'https://www.canada.ca/fr/emploi-developpement-social/services/mon-dossier/deconnexion.html',
          INTEROP_ACCOUNT_MAPPER_PROVIDER: 'default',
          INTEROP_ACCOUNT_MAPPER_BASE_URI: 'https://am-api-dev.dev-dp.dts-stn.com',
          INTEROP_ACCOUNT_MAPPER_USERINFO_PATHNAME: '/api/v1/sp/userinfo',
          HTTP_PROXY_URL: undefined,
        }),
    ).toThrow(expect.objectContaining({ errorCode: ErrorCodes.PLT_CONFIG_AUTH_PROVIDER_INVALID }));
  });
});
