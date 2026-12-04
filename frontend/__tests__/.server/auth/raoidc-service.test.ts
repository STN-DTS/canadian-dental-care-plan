import type { redirect } from 'react-router';

import { Redacted } from 'effect';
import type { JWTPayload } from 'jose';
import { subtle } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { MockProxy } from 'vitest-mock-extended';

import { DefaultRaoidcService } from '~/.server/auth/raoidc-service';
import type { RaoidcService } from '~/.server/auth/raoidc-service';
import type { ServerConfig } from '~/.server/configs';
import type { HttpClient } from '~/.server/http/http-client';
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

describe('DefaultRaoidcService', () => {
  const mockServerConfig: Pick<ServerConfig, 'AUTH_RAOIDC_BASE_URL' | 'AUTH_RAOIDC_CLIENT_ID' | 'AUTH_RAOIDC_METADATA_CACHE_TTL_SECONDS' | 'AUTH_JWT_PRIVATE_KEY' | 'AUTH_LOGOUT_REDIRECT_URL' | 'HTTP_PROXY_URL'> = {
    AUTH_RAOIDC_BASE_URL: 'https://example.com/auth',
    AUTH_RAOIDC_CLIENT_ID: 'mock_client_id',
    AUTH_RAOIDC_METADATA_CACHE_TTL_SECONDS: 10,
    AUTH_JWT_PRIVATE_KEY: Redacted.make('mock_private_key'),
    AUTH_LOGOUT_REDIRECT_URL: 'https://example.com/auth/logout',
    HTTP_PROXY_URL: 'https://example.com/proxy',
  };

  let mockHttpClient: MockProxy<HttpClient>;
  let service: RaoidcService;
  let cacheFactory: TestCacheFactory;

  beforeEach(() => {
    cacheFactory = createTestCacheFactory();
    mockHttpClient = mock<HttpClient>();
    service = new DefaultRaoidcService(mockServerConfig, mockHttpClient, cacheFactory);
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
      const otherService = new DefaultRaoidcService({ ...mockServerConfig, AUTH_RAOIDC_BASE_URL: 'https://example.com/other-auth' }, mockHttpClient, cacheFactory);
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

      expect(generateAuthorizationRequest).toHaveBeenCalledWith(mockServerMetadata.authorization_endpoint, mockServerConfig.AUTH_RAOIDC_CLIENT_ID, mockCodeChallenge, redirectUri, 'openid profile', mockState, mockNonce);
      expect(result).toEqual({ authUrl: mockAuthUrl, codeVerifier: mockCodeVerifier, nonce: mockNonce, state: mockState });
    });
  });

  describe('generateSignoutRequest', () => {
    it('should generate a signout request', () => {
      const sessionId = 'mock_session_id';
      const locale: AppLocale = 'en';
      const expectedSignoutUrl = 'mock_signout_url';

      vi.mocked(expandTemplate).mockReturnValue(expectedSignoutUrl);

      const signoutUrl = service.generateSignoutRequest({ sessionId, locale });

      expect(signoutUrl).toBe(expectedSignoutUrl);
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

      expect(fetchUserInfo).toHaveBeenCalledWith(mockServerMetadata, mockJwkSet, mockAccessToken, expect.objectContaining({ clientId: mockServerConfig.AUTH_RAOIDC_CLIENT_ID }), undefined);
      expect(result).toEqual({ accessToken: mockAccessToken, idToken: mockIdToken, userInfoToken: mockUserInfoToken });
    });

    it('should reject a callback when the ID token nonce does not match expectedNonce', async () => {
      const mockRequestUrl = new URL('http://localhost?code=mock_auth_code&state=mock_state');
      const codeVerifier = 'mock_code_verifier';
      const expectedNonce = 'expected_nonce';
      const expectedState = 'mock_state';
      const redirectUri = 'mock_redirect_uri';
      const mockIdToken = mock<IdToken & JWTPayload>({ nonce: 'different_nonce' });

      vi.mocked(generateCryptoKey).mockResolvedValueOnce(mock<CryptoKey>()).mockResolvedValueOnce(mock<CryptoKey>());
      vi.mocked(subtle.exportKey).mockResolvedValueOnce({} as JsonWebKey);
      vi.mocked(generateJwkId).mockReturnValue('mock_private_key_id');
      vi.mocked(fetchServerMetadata).mockResolvedValue({ serverMetadata: mock<ServerMetadata>(), jwkSet: mock<JWKSet>() });
      vi.mocked(fetchAccessToken).mockResolvedValue({ accessToken: 'mock_access_token', idToken: mockIdToken });

      await expect(service.handleCallback({ requestUrl: mockRequestUrl, codeVerifier, expectedNonce, expectedState, redirectUri })).rejects.toMatchObject({
        errorCode: ErrorCodes.AUTH_OIDC_CALLBACK_NONCE_MISMATCH,
        message: 'Callback ID token nonce differs from expected nonce.',
      });
      expect(fetchUserInfo).not.toHaveBeenCalled();
    });

    it('should handle a callback with error parameter', async () => {
      const mockRequestUrl = new URL('http://localhost?error=mock_error&state=mock_state');
      const codeVerifier = 'mock_code_verifier';
      const expectedNonce = 'mock_nonce';
      const expectedState = 'mock_state';
      const redirectUri = 'mock_redirect_uri';

      await expect(service.handleCallback({ requestUrl: mockRequestUrl, codeVerifier, expectedNonce, expectedState, redirectUri })).rejects.toMatchObject({
        errorCode: ErrorCodes.AUTH_OIDC_CALLBACK_PROVIDER_ERROR,
        message: 'Provider error parameter in callback.',
      });
    });

    it('should handle a callback with missing authorization code', async () => {
      const mockRequestUrl = new URL('http://localhost?state=mock_state');
      const codeVerifier = 'mock_code_verifier';
      const expectedNonce = 'mock_nonce';
      const expectedState = 'mock_state';
      const redirectUri = 'mock_redirect_uri';

      await expect(service.handleCallback({ requestUrl: mockRequestUrl, codeVerifier, expectedNonce, expectedState, redirectUri })).rejects.toMatchObject({
        errorCode: ErrorCodes.AUTH_OIDC_CALLBACK_CODE_MISSING,
        message: 'Callback lacks authorization code.',
      });
    });

    it('should handle a callback with state mismatch', async () => {
      const mockRequestUrl = new URL('http://localhost?code=mock_auth_code&state=wrong_state');
      const codeVerifier = 'mock_code_verifier';
      const expectedNonce = 'mock_nonce';
      const expectedState = 'mock_state';
      const redirectUri = 'mock_redirect_uri';

      await expect(service.handleCallback({ requestUrl: mockRequestUrl, codeVerifier, expectedNonce, expectedState, redirectUri })).rejects.toMatchObject({
        errorCode: ErrorCodes.AUTH_OIDC_CALLBACK_STATE_MISMATCH,
        message: 'Callback state differs from expected state.',
      });
    });
  });
});
