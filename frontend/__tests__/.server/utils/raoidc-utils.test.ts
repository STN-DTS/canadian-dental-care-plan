import { CompactEncrypt, SignJWT, errors as joseErrors } from 'jose';
import type { webcrypto } from 'node:crypto';
import { subtle } from 'node:crypto';
import { MockAgent, Response, fetch } from 'undici';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { FetchFn } from '~/.server/http/http-client';
import type { ClientMetadata, JWKSet, ServerMetadata } from '~/.server/utils/raoidc-utils';
import { fetchAccessToken, fetchServerMetadata, fetchUserInfo, generateAuthorizationRequest, generateCallbackUri, generateCodeChallenge, generateRandomNonce, generateRandomState, generateRandomString, validateSession } from '~/.server/utils/raoidc-utils';
import { ErrorCodes } from '~/errors/error-codes';

describe('raoidc-utils', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  describe('random string generation utils', () => {
    it('should generate a random nonce', () => {
      expect(generateRandomNonce().length).toEqual(32);
    });

    it('should generate a random code verifier and a code challenge', () => {
      const { codeChallenge, codeVerifier } = generateCodeChallenge();

      expect(codeChallenge.length).toEqual(43);
      expect(codeVerifier.length).toEqual(64);
    });

    it('should generate a random state', () => {
      expect(generateRandomState().length).toEqual(32);
    });

    it('should generate a random string of specified length using CSPRNG instead of Math.random', () => {
      const mathRandomSpy = vi.spyOn(Math, 'random');

      const value = generateRandomString(32);

      expect(value).toMatch(/^[0-9a-z]{32}$/);
      expect(mathRandomSpy).not.toHaveBeenCalled();
    });
  });

  describe('OIDC requests', () => {
    it('should generate an OIDC callback URI', () => {
      const callbackUri = generateCallbackUri('http://localhost:3000', 'provider-id');
      expect(callbackUri).toEqual('http://localhost:3000/auth/callback/provider-id');
    });

    it('should generate an OIDC authorization request with a supplied nonce', () => {
      const authorizationRequest = generateAuthorizationRequest('https://example.com/auth', 'client-id', 'code-challenge', 'http://localhost:3000/auth/callback/provider-id', 'scope', 'state', 'expected-nonce');
      const searchParams = authorizationRequest.searchParams;

      expect(authorizationRequest.origin).toEqual('https://example.com');
      expect(authorizationRequest.pathname).toEqual('/auth');
      expect(searchParams.get('client_id')).toEqual('client-id');
      expect(searchParams.get('code_challenge')).toEqual('code-challenge');
      expect(searchParams.get('code_challenge_method')).toEqual('S256');
      expect(searchParams.get('nonce')).toEqual('expected-nonce');
      expect(searchParams.get('redirect_uri')).toEqual('http://localhost:3000/auth/callback/provider-id');
      expect(searchParams.get('response_type')).toEqual('code');
      expect(searchParams.get('scope')).toEqual('scope');
      expect(searchParams.get('state')).toEqual('state');
    });

    it('should fetch server metadata', async () => {
      const mockAgent = new MockAgent();
      const mockPool = mockAgent.get('https://auth.example.com');
      mockPool
        .intercept({ path: '/.well-known/openid-configuration' }) //
        .reply(200, {
          authorization_endpoint: 'https://auth.example.com/authorize',
          issuer: 'https://auth.example.com',
          jwks_uri: 'https://auth.example.com/jwks',
          token_endpoint: 'https://auth.example.com/token',
          userinfo_endpoint: 'https://auth.example.com/userinfo',
        });
      mockPool
        .intercept({ path: '/jwks' }) //
        .reply(200, { keys: [{ kid: 'key-id', kty: 'RSA', n: 'AQAB', e: 'AQAB' }] });

      const fetchFn: typeof fetch = async (input, init) => await fetch(input, { ...init, dispatcher: mockPool });

      const { jwkSet, serverMetadata } = await fetchServerMetadata('https://auth.example.com', fetchFn);

      expect(jwkSet.keys[0]?.kid).toEqual('key-id');
      expect(jwkSet.keys[0]?.kty).toEqual('RSA');
      expect(jwkSet.keys[0]?.n).toEqual('AQAB');
      expect(jwkSet.keys[0]?.e).toEqual('AQAB');

      expect(serverMetadata.issuer).toEqual('https://auth.example.com');
      expect(serverMetadata.authorization_endpoint).toEqual('https://auth.example.com/authorize');
      expect(serverMetadata.jwks_uri).toEqual('https://auth.example.com/jwks');
      expect(serverMetadata.token_endpoint).toEqual('https://auth.example.com/token');
      expect(serverMetadata.userinfo_endpoint).toEqual('https://auth.example.com/userinfo');
    });

    it('should validate session', async () => {
      const mockAgent = new MockAgent();
      const mockPool = mockAgent.get('https://auth.example.com');
      mockPool
        .intercept({
          path: '/validatesession',
          query: {
            client_id: 'client-id',
            shared_session_id: 'session-id',
          },
        })
        .reply(200, 'true');

      const fetchFn: typeof fetch = async (input, init) => await fetch(input, { ...init, dispatcher: mockPool });

      const result = await validateSession('https://auth.example.com', 'client-id', 'session-id', fetchFn);

      expect(result).toEqual(true);
    });
  });

  describe('JWT issuer and audience verification', () => {
    const serverMetadata: ServerMetadata = {
      authorization_endpoint: 'https://auth.example.com/authorize',
      issuer: 'https://auth.example.com',
      jwks_uri: 'https://auth.example.com/jwks',
      token_endpoint: 'https://auth.example.com/token',
      userinfo_endpoint: 'https://auth.example.com/userinfo',
    };
    const serverKid = 'server-key-1';

    let client: ClientMetadata;
    let clientEncryptKey: webcrypto.CryptoKey;
    let serverSignKey: webcrypto.CryptoKey;
    let serverJwks: JWKSet;

    beforeAll(async () => {
      const rsaEncKeys = await subtle.generateKey({ name: 'RSA-OAEP', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['encrypt', 'decrypt']);
      const rsaSignKeys = await subtle.generateKey({ name: 'RSA-PSS', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);

      clientEncryptKey = rsaEncKeys.publicKey;
      serverSignKey = rsaSignKeys.privateKey;
      const serverPublicJwk = await subtle.exportKey('jwk', rsaSignKeys.publicKey);
      serverJwks = { keys: [{ kid: serverKid, ...serverPublicJwk }] };
      client = {
        clientId: 'CDCP',
        privateDecryptionKey: rsaEncKeys.privateKey,
        privateSigningKey: rsaSignKeys.privateKey,
        privateKeyId: 'client-key-1',
      };
    });

    async function createEncryptedJwt(payload: Record<string, unknown>): Promise<string> {
      const signed = await new SignJWT(payload).setProtectedHeader({ alg: 'PS256', kid: serverKid }).sign(serverSignKey);
      return await new CompactEncrypt(new TextEncoder().encode(signed)).setProtectedHeader({ alg: 'RSA-OAEP-256', enc: 'A256GCM' }).encrypt(clientEncryptKey);
    }

    it('accepts id_token and userinfo_token whose issuer and audience match server metadata and clientId', async () => {
      const idTokenJwe = await createEncryptedJwt({ iss: serverMetadata.issuer, aud: client.clientId, sub: 'user-1', sid: 'sid-1', nonce: 'nonce-1' });
      const userInfoJwe = await createEncryptedJwt({ iss: serverMetadata.issuer, aud: client.clientId, sub: 'user-1', sin: '800000002' });

      const tokenFetch: FetchFn = async () => await Promise.resolve(new Response(JSON.stringify({ access_token: 'access-1', id_token: idTokenJwe }), { status: 200 }));
      const userInfoFetch: FetchFn = async () => await Promise.resolve(new Response(JSON.stringify({ userinfo_token: userInfoJwe }), { status: 200 }));

      const { idToken } = await fetchAccessToken(serverMetadata, serverJwks, 'code-1', client, 'verifier-1', 'https://app.example.test/auth/callback/raoidc', tokenFetch);
      const userInfoToken = await fetchUserInfo(serverMetadata, serverJwks, 'access-1', client, userInfoFetch);

      expect(idToken.sub).toBe('user-1');
      expect(userInfoToken.sin).toBe('800000002');
    });

    it.each([
      ['wrong issuer', { iss: 'https://wrong-issuer.example.com', aud: 'CDCP', sub: 'user-1' }],
      ['missing issuer', { aud: 'CDCP', sub: 'user-1' }],
      ['wrong audience', { iss: 'https://auth.example.com', aud: 'OTHER_CLIENT', sub: 'user-1' }],
      ['missing audience', { iss: 'https://auth.example.com', sub: 'user-1' }],
    ])('rejects id_token and userinfo_token with %s', async (_label, payload) => {
      const jwe = await createEncryptedJwt(payload);
      const tokenFetch: FetchFn = async () => await Promise.resolve(new Response(JSON.stringify({ access_token: 'access-1', id_token: jwe }), { status: 200 }));
      const userInfoFetch: FetchFn = async () => await Promise.resolve(new Response(JSON.stringify({ userinfo_token: jwe }), { status: 200 }));

      await expect(fetchAccessToken(serverMetadata, serverJwks, 'code-1', client, 'verifier-1', 'https://app.example.test/auth/callback/raoidc', tokenFetch)).rejects.toBeInstanceOf(joseErrors.JWTClaimValidationFailed);
      await expect(fetchUserInfo(serverMetadata, serverJwks, 'access-1', client, userInfoFetch)).rejects.toBeInstanceOf(joseErrors.JWTClaimValidationFailed);
    });

    it('keeps non-200 OIDC statuses in metadata without changing the application status', async () => {
      const errorFetch =
        (status: number): FetchFn =>
        async () =>
          await Promise.resolve(new Response(null, { status }));

      await expect(fetchAccessToken(serverMetadata, serverJwks, 'code-1', client, 'verifier-1', 'https://app.example.test/auth/callback/raoidc', errorFetch(400))).rejects.toMatchObject({
        errorCode: ErrorCodes.AUTH_OIDC_ACCESS_TOKEN_FETCH_FAILED,
        httpStatusCode: 500,
        meta: { upstreamHttpStatusCode: 400 },
      });

      await expect(fetchUserInfo(serverMetadata, serverJwks, 'access-1', client, errorFetch(401))).rejects.toMatchObject({
        errorCode: ErrorCodes.AUTH_OIDC_USER_INFO_FETCH_FAILED,
        httpStatusCode: 500,
        meta: { upstreamHttpStatusCode: 401 },
      });

      await expect(validateSession('https://auth.example.com', 'client-id', 'session-id', errorFetch(503))).rejects.toMatchObject({
        errorCode: ErrorCodes.AUTH_OIDC_SESSION_VALIDATION_FAILED,
        httpStatusCode: 500,
        meta: { upstreamHttpStatusCode: 503 },
      });

      await expect(fetchServerMetadata('https://auth.example.com', errorFetch(502))).rejects.toMatchObject({
        errorCode: ErrorCodes.AUTH_OIDC_SERVER_METADATA_FETCH_FAILED,
        httpStatusCode: 500,
        meta: { upstreamHttpStatusCode: 502 },
      });

      const jwksFailFetch: FetchFn = async (input) => await Promise.resolve(String(input).endsWith('/.well-known/openid-configuration') ? new Response(JSON.stringify(serverMetadata), { status: 200 }) : new Response(null, { status: 503 }));
      await expect(fetchServerMetadata('https://auth.example.com', jwksFailFetch)).rejects.toMatchObject({
        errorCode: ErrorCodes.AUTH_OIDC_JWKS_FETCH_FAILED,
        httpStatusCode: 500,
        meta: { upstreamHttpStatusCode: 503 },
      });
    });
  });
});
