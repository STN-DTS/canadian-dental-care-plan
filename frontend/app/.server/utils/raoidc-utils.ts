import { invariant } from '@dts-stn/invariant';
import type { JWK, JWTPayload, JWTVerifyResult } from 'jose';
import { SignJWT, compactDecrypt, decodeProtectedHeader, importJWK, jwtVerify } from 'jose';
import type { webcrypto } from 'node:crypto';
import { createHash, subtle } from 'node:crypto';
import { fetch } from 'undici';

import type { FetchFn } from '~/.server/http/http-client';
import { createLogger } from '~/.server/logging';
/**
 * Utility functions to help with RAOIDC requests.
 */
import { ATTR_CDCP_AUTH_SESSION_VALID } from '~/.server/logging/log-attributes';
import { randomString } from '~/.server/utils/crypto-utils';
import { throwAppError } from '~/.server/utils/error-utils';
import { ErrorCodes } from '~/errors/error-codes';

/**
 * An OIDC ID token.
 */
export interface IdToken extends Record<string, unknown> {
  aud: string;
  exp: number;
  iat: number;
  iss: string;
  jti: string;
  nbf: number;
  nonce: string;
  sid: string;
  sub: string;
  //
  // optional
  //
  locale?: string;
}

/**
 * An OIDC userinfo token.
 */
export interface UserinfoToken extends Record<string, unknown> {
  aud: string;
  exp: number;
  iat: number;
  iss: string;
  jti: string;
  nbf: number;
  sub: string;
  //
  // optional
  //
  birthdate?: string;
  locale?: string;
  sin?: string;
  mocked?: boolean;
}

/**
 * The response returned from an the auth server's token endpoint.
 */
export interface TokenEndpointResponse extends Record<string, unknown> {
  access_token: string;
  id_token: string;
  //
  // optional
  //
  expires_at?: number;
  expires_in?: number;
  refresh_token?: string;
  scope?: string;
  session_state?: string;
  token_type?: string;
}

/**
 * The response returned from an the auth server's userinfo endpoint.
 */
export interface UserinfoResponse extends Record<string, unknown> {
  userinfo_token: string;
}

/**
 * An OIDC client.
 */
export interface ClientMetadata {
  /**
   * The OIDC client ID.
   */
  clientId: string;
  /**
   * The application's private decryption key.
   * Used for decrypting the userinfo token payload.
   */
  privateDecryptionKey: webcrypto.CryptoKey;
  /**
   * The application's private signing key.
   * Used for client assertion signing during token exchange.
   */
  privateSigningKey: webcrypto.CryptoKey;
  /**
   * A unique identifier identifying the private RSA signing key of the client.
   */
  privateKeyId: string;
}

/**
 * An OIDC authentication server.
 * Returned by the OIDC server's discovery endpoint.
 *
 * @see https://datatracker.ietf.org/doc/html/rfc8414#section-2
 */
export interface ServerMetadata extends Record<string, unknown> {
  authorization_endpoint: string;
  issuer: string;
  jwks_uri: string;
  token_endpoint: string;
  userinfo_endpoint: string;
  //
  // optional fields
  //
  end_session_endpoint?: string;
  introspection_endpoint_auth_methods_supported?: Array<string>;
  introspection_endpoint_auth_signing_alg_values_supported?: Array<string>;
  mtls_endpoint_aliases?: {
    device_authorization_endpoint?: string;
    introspection_endpoint?: string;
    revocation_endpoint?: string;
    token_endpoint?: string;
    userinfo_endpoint?: string;
  };
  registration_endpoint?: string;
  request_object_signing_alg_values_supported?: Array<string>;
  revocation_endpoint_auth_methods_supported?: Array<string>;
  revocation_endpoint_auth_signing_alg_values_supported?: Array<string>;
  revocation_endpoint?: string;
  token_endpoint_auth_methods_supported?: Array<string>;
  token_endpoint_auth_signing_alg_values_supported?: Array<string>;
}

/**
 * JsonWebKey set.
 * Returned from the auth server's JWKS endpoint.
 */
export interface JWKSet {
  keys: Array<JWK & Record<string, unknown>>;
}

/**
 * Fetches an auth server's metadata via its well-known discovery URL.
 *
 * @see https://datatracker.ietf.org/doc/html/rfc8414#section-3
 */
export async function fetchServerMetadata(authServerUrl: string, fetchFn?: FetchFn) {
  const log = createLogger('raoidc-utils/fetchServerMetadata');
  const discoveryUrl = authServerUrl + '/.well-known/openid-configuration';
  log.debug('Fetching OIDC server metadata');

  // oxfmt-ignore
  const discoveryResponse = fetchFn
    ? await fetchFn(discoveryUrl)
    : await fetch(discoveryUrl);

  if (discoveryResponse.status !== 200) {
    throwAppError('Discovery document fetch non-200.', ErrorCodes.AUTH_OIDC_SERVER_METADATA_FETCH_FAILED, {
      meta: { upstreamHttpStatusCode: discoveryResponse.status },
    });
  }

  const serverMetadata = (await discoveryResponse.json()) as ServerMetadata;
  validateServerMetadata(serverMetadata);
  log.trace('OIDC server metadata received and validated');

  log.debug('Fetching OIDC server public keys');

  // oxfmt-ignore
  const jwksResponse = fetchFn
    ? await fetchFn(serverMetadata.jwks_uri)
    : await fetch(serverMetadata.jwks_uri);

  if (jwksResponse.status !== 200) {
    throwAppError('JWKS fetch non-200.', ErrorCodes.AUTH_OIDC_JWKS_FETCH_FAILED, {
      meta: { upstreamHttpStatusCode: jwksResponse.status },
    });
  }

  const jwkSet = (await jwksResponse.json()) as JWKSet;
  validateJwkSet(jwkSet);
  log.trace('OIDC server public keys received and validated');

  return { jwkSet, serverMetadata };
}

/**
 * Generate an OIDC authorization request that is used to start the OIDC login process.
 *
 * @see https://datatracker.ietf.org/doc/html/rfc6749#section-4.1.1
 */
export function generateAuthorizationRequest(authorizationUri: string, clientId: string, codeChallenge: string, redirectUri: string, scope: string, state: string, nonce = generateRandomNonce()) {
  const log = createLogger('raoidc-utils/generateAuthorizationRequest');
  const codeChallengeMethod = 'S256';
  const responseType = 'code';

  const authorizationRequest = new URL(authorizationUri);
  authorizationRequest.searchParams.set('client_id', clientId);
  authorizationRequest.searchParams.set('code_challenge', codeChallenge);
  authorizationRequest.searchParams.set('code_challenge_method', codeChallengeMethod);
  authorizationRequest.searchParams.set('nonce', nonce);
  authorizationRequest.searchParams.set('redirect_uri', redirectUri);
  authorizationRequest.searchParams.set('response_type', responseType);
  authorizationRequest.searchParams.set('scope', scope);
  authorizationRequest.searchParams.set('state', state);

  log.debug('OIDC authorization request generated');
  return authorizationRequest;
}

/**
 * Exchange an OIDC authorization code for an access token and id token.
 *
 * @see https://datatracker.ietf.org/doc/html/rfc6749#section-4.1.3
 */
export async function fetchAccessToken(serverMetadata: ServerMetadata, serverJwks: JWKSet, authCode: string, client: ClientMetadata, codeVerifier: string, redirectUri: string, fetchFn?: FetchFn) {
  const log = createLogger('raoidc-utils/fetchAccessToken');
  log.debug('Exchanging authorization code for access/id tokens');

  const clientAssertion = await createClientAssertion(serverMetadata.issuer, client);
  const clientAssertionType = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
  const grantType = 'authorization_code';

  const fetchOptions = {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      client_id: client.clientId,
      client_assertion_type: clientAssertionType,
      client_assertion: clientAssertion,
      code: authCode,
      code_verifier: codeVerifier,
      grant_type: grantType,
      redirect_uri: redirectUri,
    }).toString(),
  };

  // oxfmt-ignore
  const response = fetchFn
    ? await fetchFn(serverMetadata.token_endpoint, fetchOptions)
    : await fetch(serverMetadata.token_endpoint, fetchOptions);

  if (response.status !== 200) {
    throwAppError('Token endpoint non-200.', ErrorCodes.AUTH_OIDC_ACCESS_TOKEN_FETCH_FAILED, {
      meta: { upstreamHttpStatusCode: response.status },
    });
  }

  const tokenEndpointResponse = (await response.json()) as TokenEndpointResponse;
  validateAuthorizationToken(tokenEndpointResponse);

  const accessToken = tokenEndpointResponse.access_token;

  const decryptedIdToken = await decryptJwe(tokenEndpointResponse.id_token, client.privateDecryptionKey);
  const idTokenVerifyResult: JWTVerifyResult<IdToken> = await verifyJwt(decryptedIdToken, serverJwks, {
    issuer: serverMetadata.issuer,
    audience: client.clientId,
  });
  const idToken = idTokenVerifyResult.payload;

  return { accessToken, idToken };
}

/**
 * Fetch the current user's info from the auth server's userinfo endpoint.
 */
export async function fetchUserInfo(serverMetadata: ServerMetadata, serverJwks: JWKSet, accessToken: string, client: ClientMetadata, fetchFn?: FetchFn) {
  const log = createLogger('raoidc-utils/fetchUserInfo');
  log.debug('Fetching user info');

  const fetchOptions = {
    headers: {
      Accept: 'application/json, application/jwt',
      Authorization: `Bearer ${accessToken}`,
    },
  };

  // oxfmt-ignore
  const response = fetchFn
    ? await fetchFn(serverMetadata.userinfo_endpoint, fetchOptions)
    : await fetch(serverMetadata.userinfo_endpoint, fetchOptions);

  if (response.status !== 200) {
    throwAppError('Userinfo endpoint non-200.', ErrorCodes.AUTH_OIDC_USER_INFO_FETCH_FAILED, {
      meta: { upstreamHttpStatusCode: response.status },
    });
  }

  const userInfoResponse = (await response.json()) as UserinfoResponse;
  validateUserInfoTokenResponse(userInfoResponse);

  const decryptedUserinfoToken = await decryptJwe(userInfoResponse.userinfo_token, client.privateDecryptionKey);
  const userinfoTokenVerifyResult: JWTVerifyResult<UserinfoToken> = await verifyJwt(decryptedUserinfoToken, serverJwks, {
    issuer: serverMetadata.issuer,
    audience: client.clientId,
  });
  const userinfoToken = userinfoTokenVerifyResult.payload;

  return userinfoToken;
}

/**
 * Validate (and extend) an RAOIDC session.
 *
 * This function is used to detect whether or not a user has timed out, or
 * logged out in RAOIDC/ECAS protected space. A noteworthy side-effect of this
 * validation call is that the user's RAOIDC/ECAS session is extended for
 * another TTL (typically 20 minutes).
 */
export async function validateSession(authUrl: string, clientId: string, sessionId: string, fetchFn?: FetchFn) {
  const log = createLogger('raoidc-utils/validateSession');
  const validateUrl = new URL('validatesession', authUrl + '/');
  log.debug('Validating and extending RAOIDC provider session');

  validateUrl.searchParams.set('client_id', clientId);
  validateUrl.searchParams.set('shared_session_id', sessionId);

  // oxfmt-ignore
  const response = fetchFn
    ? await fetchFn(validateUrl)
    : await fetch(validateUrl);

  if (response.status !== 200) {
    throwAppError('Session validation endpoint non-200.', ErrorCodes.AUTH_OIDC_SESSION_VALIDATION_FAILED, {
      meta: { upstreamHttpStatusCode: response.status },
    });
  }

  // RAOIDC will return simply 'true' or 'false'
  // to indicate if the session is valid
  const result = (await response.text()) === 'true';

  log.debug('RAOIDC provider session validation completed', { [ATTR_CDCP_AUTH_SESSION_VALID]: result });
  return result;
}

/**
 * Creates an OIDC client assertion.
 *
 * @see https://datatracker.ietf.org/doc/html/rfc7521
 */
async function createClientAssertion(issuer: string, client: ClientMetadata) {
  const log = createLogger('raoidc-utils/createClientAssertion');
  log.debug('Creating OIDC client assertion');

  const now = Math.floor(Temporal.Now.instant().epochMilliseconds / 1000); // current time, rounded down to the nearest second
  const expiry = now + 60; // valid for 1 minute
  const jwtId = generateRandomString(32); // mitigate replay attacks

  const header = {
    alg: 'PS256',
    kid: client.privateKeyId,
  };

  const payload = {
    aud: issuer,
    exp: expiry,
    iat: now,
    iss: client.clientId,
    jti: jwtId,
    nbf: now,
    sub: client.clientId,
  };

  // oxfmt-ignore
  return await new SignJWT(payload)
    .setProtectedHeader(header)
    .sign(client.privateSigningKey);
}

/**
 * Decrypt a JWE token using the provided private key.
 */
async function decryptJwe(jwe: string, privateKey: webcrypto.CryptoKey) {
  const { kty, ...restOfJwk } = await subtle.exportKey('jwk', privateKey);
  invariant(kty, 'Expected JWK to have a key type');

  const key = await importJWK({ ...restOfJwk, kty }, 'RSA-OAEP-256');
  const decryptResult = await compactDecrypt(jwe, key);

  return Buffer.from(decryptResult.plaintext).toString();
}

/**
 * Creates the OIDC callback URL.
 *
 * @see https://datatracker.ietf.org/doc/html/rfc6749#section-3.1.2
 */
export function generateCallbackUri(baseUri: string, providerId: string) {
  return new URL(`/auth/callback/${providerId}`, baseUri).href;
}

/**
 * Generate an OIDC code challenge from the verifier string.
 *
 * @see https://www.iana.org/assignments/oauth-parameters/oauth-parameters.xhtml#pkce-code-challenge-method
 */
export function generateCodeChallenge() {
  const codeVerifier = generateRandomCodeVerifier();
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
  return { codeChallenge, codeVerifier };
}

/**
 * Generate a random OIDC code verifier.
 *
 * @see https://www.iana.org/assignments/oauth-parameters/oauth-parameters.xhtml#parameters
 */
export function generateRandomCodeVerifier(len = 64) {
  return generateRandomString(len);
}

/**
 * Generate a random nonce string.
 */
export function generateRandomNonce(len = 32) {
  return generateRandomString(len);
}

/**
 * Generate a random state state.
 */
export function generateRandomState(len = 32) {
  return generateRandomString(len);
}

/**
 * Generate a cryptographically random alphanumeric string.
 */
export function generateRandomString(length: number) {
  return randomString(length);
}

function validateAuthorizationToken(tokenEndpointResponse: TokenEndpointResponse) {
  const log = createLogger('raoidc-utils/validateAuthorizationToken');

  if (!tokenEndpointResponse.access_token) {
    throwAppError('Token response lacks access_token.', ErrorCodes.AUTH_OIDC_ACCESS_TOKEN_CLAIM_MISSING);
  }

  if (!tokenEndpointResponse.id_token) {
    throwAppError('Token response lacks id_token.', ErrorCodes.AUTH_OIDC_ID_TOKEN_CLAIM_MISSING);
  }

  log.debug('Authorization token successfully validated');
}

function validateUserInfoTokenResponse(userInfoResponse: UserinfoResponse) {
  const log = createLogger('raoidc-utils/validateUserInfoTokenResponse');

  if (!userInfoResponse.userinfo_token) {
    throwAppError('Userinfo response lacks userinfo_token.', ErrorCodes.AUTH_OIDC_USER_INFO_TOKEN_CLAIM_MISSING);
  }

  log.debug('Userinfo token successfully validated');
}

/**
 * Throw if the JWK set is fubar.
 */
function validateJwkSet(jwkSet: JWKSet) {
  const log = createLogger('raoidc-utils/validateJwkSet');

  if (jwkSet.keys.length === 0) {
    throwAppError('JWK set has no keys.', ErrorCodes.AUTH_OIDC_JWK_SET_EMPTY);
  }

  log.debug('JWK set successfully validated');
}

/**
 * Throw if the server metadata is fubar.
 */
function validateServerMetadata(serverMetadata: ServerMetadata) {
  const log = createLogger('raoidc-utils/validateServerMetadata');
  log.debug('Validating server metadata');

  if (!serverMetadata.issuer) {
    throwAppError('Metadata lacks issuer.', ErrorCodes.AUTH_OIDC_METADATA_ISSUER_MISSING);
  }

  if (!serverMetadata.authorization_endpoint) {
    throwAppError('Metadata lacks authorization endpoint.', ErrorCodes.AUTH_OIDC_METADATA_AUTHORIZATION_ENDPOINT_MISSING);
  }

  if (!serverMetadata.token_endpoint) {
    throwAppError('Metadata lacks token endpoint.', ErrorCodes.AUTH_OIDC_METADATA_TOKEN_ENDPOINT_MISSING);
  }

  if (!serverMetadata.userinfo_endpoint) {
    throwAppError('Metadata lacks userinfo endpoint.', ErrorCodes.AUTH_OIDC_METADATA_USER_INFO_ENDPOINT_MISSING);
  }

  if (!serverMetadata.jwks_uri) {
    throwAppError('Metadata lacks JWKS endpoint.', ErrorCodes.AUTH_OIDC_METADATA_JWKS_ENDPOINT_MISSING);
  }

  log.debug('OIDC server metadata successfully validated');
}

/**
 * Verify a JWT by checking its signature and expected issuer/audience claims against a collection of JWKs.
 */
async function verifyJwt<Payload = JWTPayload>(jwt: string, jwks: JWKSet, options: { issuer: string; audience: string }) {
  const { alg, kid } = decodeProtectedHeader(jwt);
  const key = jwks.keys.find((jwk) => jwk.kid === kid);

  if (!key) {
    throwAppError('No JWK matches JWT key ID.', ErrorCodes.AUTH_OIDC_JWT_KEY_NOT_FOUND);
  }

  const jwk = await importJWK(key, alg);
  return await jwtVerify<Payload>(jwt, jwk, options);
}
