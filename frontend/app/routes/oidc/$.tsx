import { redirectDocument } from 'react-router';

import { ATTR_ERROR_TYPE, ATTR_URL_PATH } from '@opentelemetry/semantic-conventions';
import { Redacted } from 'effect';
import { CompactEncrypt, SignJWT } from 'jose';
import { subtle } from 'node:crypto';
import * as z from 'zod';

import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import { createLogger } from '~/.server/logging';
import { generateCryptoKey } from '~/.server/utils/crypto-utils';
import type { MockName } from '~/.server/utils/env-utils';
import type { ServerMetadata, TokenEndpointResponse, UserinfoResponse } from '~/.server/utils/raoidc-utils';
import { generateRandomString } from '~/.server/utils/raoidc-utils';

import type { Route } from './+types/$';

type RaoidcServerConfig = Extract<ServerConfig, { AUTH_PROVIDER: 'raoidc' }>;

const MAX_MOCK_AUTH_CODE_NONCES = 1000;
const mockAuthCodeNonces = new Map<string, string>();

function rememberMockAuthCodeNonce(code: string, nonce: string): void {
  if (mockAuthCodeNonces.size >= MAX_MOCK_AUTH_CODE_NONCES) {
    const oldestCode = mockAuthCodeNonces.keys().next().value;

    if (oldestCode !== undefined) {
      mockAuthCodeNonces.delete(oldestCode);
    }
  }

  mockAuthCodeNonces.set(code, nonce);
}

function consumeMockAuthCodeNonce(code: string | null): string {
  if (!code) {
    return 'mock-nonce';
  }

  const nonce = mockAuthCodeNonces.get(code);

  if (nonce !== undefined) {
    mockAuthCodeNonces.delete(code);
    return nonce;
  }

  return 'mock-nonce';
}

export async function loader({ context, params, url }: Route.LoaderArgs) {
  const serverConfig = getRaoidcMockServerConfig({ context });

  const log = createLogger('oidc.$/loader');
  const { '*': slug } = params;

  switch (slug) {
    case '.well-known/openid-configuration': {
      log.debug('Handling mock OIDC request', { [ATTR_URL_PATH]: url.pathname });
      return handleOpenidConfigurationRequest(serverConfig);
    }

    case 'authorize': {
      log.debug('Handling mock OIDC request', { [ATTR_URL_PATH]: url.pathname });
      return handleMockAuthorizeRequest({ context, serverConfig, url });
    }

    case 'jwks': {
      log.debug('Handling mock OIDC request', { [ATTR_URL_PATH]: url.pathname });
      return await handleJwksRequest(serverConfig);
    }

    case 'userinfo': {
      log.debug('Handling mock OIDC request', { [ATTR_URL_PATH]: url.pathname });
      return await handleUserInfoRequest(serverConfig);
    }

    case 'validatesession': {
      log.debug('Handling mock OIDC request', { [ATTR_URL_PATH]: url.pathname });
      return handleValidateSessionRequest();
    }

    default: {
      log.debug('Unknown mock OIDC route requested', { [ATTR_URL_PATH]: url.pathname, [ATTR_ERROR_TYPE]: 'unknown_mock_oidc_route' });
      return Response.json(null, { status: 404 });
    }
  }
}

export async function action({ context, params, request, url }: Route.ActionArgs) {
  const serverConfig = getRaoidcMockServerConfig({ context });

  const { appContainer } = context.get(appContext);
  const securityHandler = appContainer.get(TYPES.SecurityHandler);
  securityHandler.validateRequestMethod({ request, allowedMethods: ['POST'] });

  const log = createLogger('oidc.$/action');
  const { '*': slug } = params;

  switch (slug) {
    case 'token': {
      log.debug('Handling mock OIDC request', { [ATTR_URL_PATH]: url.pathname });
      return await handleTokenRequest(serverConfig, request);
    }

    default: {
      log.debug('Unknown mock OIDC route requested', { [ATTR_URL_PATH]: url.pathname, [ATTR_ERROR_TYPE]: 'unknown_mock_oidc_route' });
      return Response.json(null, { status: 404 });
    }
  }
}

function getRaoidcMockServerConfig({ context }: Pick<Route.LoaderArgs, 'context'>): RaoidcServerConfig {
  const { appContainer } = context.get(appContext);
  const serverConfig = appContainer.get(TYPES.ServerConfig);
  const mockName = 'raoidc' satisfies MockName;

  // The mock simulates RAOIDC, so it is only served when RAOIDC is configured and its mock is enabled.
  if (serverConfig.AUTH_PROVIDER !== 'raoidc' || !serverConfig.ENABLED_MOCKS.includes(mockName)) {
    const log = createLogger('routes/oidc/getRaoidcMockServerConfig');
    log.debug('RAOIDC mock is disabled');
    throw Response.json(null, { status: 404 });
  }

  return serverConfig;
}

//
// OIDC `/.well-known/openid-configuration` endpoint mock
//
function handleOpenidConfigurationRequest(serverConfig: RaoidcServerConfig): Response {
  const { AUTH_RAOIDC_BASE_URL } = serverConfig;
  const ServerMetadata: ServerMetadata = {
    issuer: 'GC-ECAS-MOCK',
    authorization_endpoint: `${AUTH_RAOIDC_BASE_URL}/authorize`,
    token_endpoint: `${AUTH_RAOIDC_BASE_URL}/token`,
    jwks_uri: `${AUTH_RAOIDC_BASE_URL}/jwks`,
    scopes_supported: ['openid', 'profile'],
    claims_supported: ['sub', 'sin', 'birthdate'],
    response_types_supported: ['code'],
    subject_types_supported: ['pairwise'],
    id_token_signing_alg_values_supported: ['RS256', 'RS512'],
    userinfo_endpoint: `${AUTH_RAOIDC_BASE_URL}/userinfo`,
    revocation_endpoint: `${AUTH_RAOIDC_BASE_URL}/revoke`,
    grant_types_supported: 'authorization_code',
    id_token_encryption_alg_values_supported: ['RSA-OAEP-256'],
    id_token_encryption_enc_values_supported: ['A256GCM'],
    userinfo_signing_alg_values_supported: ['RS256', 'RS512'],
    userinfo_encryption_alg_values_supported: ['RSA-OAEP-256'],
    userinfo_encryption_enc_values_supported: ['A256GCM'],
  } as ServerMetadata;

  return Response.json(ServerMetadata);
}

//
// OIDC `/jwks` endpoint mock
//
async function handleJwksRequest(serverConfig: RaoidcServerConfig): Promise<Response> {
  const { AUTH_JWT_PUBLIC_KEY } = serverConfig;

  const serverVerificationKey = await generateCryptoKey(AUTH_JWT_PUBLIC_KEY, 'verify');
  const publicJwk = await subtle.exportKey('jwk', serverVerificationKey);

  return Response.json({
    keys: [{ kid: '00000000-0000-0000-0000-000000000000', ...publicJwk }],
  });
}

//
// OIDC `/token` endpoint mock
//
async function handleTokenRequest(serverConfig: RaoidcServerConfig, request: Request): Promise<Response> {
  const { AUTH_JWT_PRIVATE_KEY, AUTH_JWT_PUBLIC_KEY, AUTH_RAOIDC_CLIENT_ID } = serverConfig;
  const bodyParams = new URLSearchParams(await request.text());
  const nonce = consumeMockAuthCodeNonce(bodyParams.get('code'));

  // RAOIDC returns an access token that is encrypted using its private key
  const encryptedAccessToken = await generateAccessToken(AUTH_JWT_PUBLIC_KEY, AUTH_JWT_PRIVATE_KEY);

  // RAOIDC returns an id token that is encrypted using the CDCP's public key
  const encryptedIdToken = await generateIdToken(AUTH_JWT_PUBLIC_KEY, AUTH_JWT_PRIVATE_KEY, AUTH_RAOIDC_CLIENT_ID, nonce);

  const token: TokenEndpointResponse = {
    access_token: encryptedAccessToken,
    id_token: encryptedIdToken,
    token_type: 'Bearer',
    expires_in: 300,
  };

  return Response.json(token);
}

//
// OIDC `/userinfo` endpoint mock
//
async function handleUserInfoRequest(serverConfig: RaoidcServerConfig): Promise<Response> {
  const { AUTH_JWT_PRIVATE_KEY, AUTH_JWT_PUBLIC_KEY, AUTH_RAOIDC_CLIENT_ID } = serverConfig;

  const encryptedUserinfoToken = await generateUserInfoToken(AUTH_JWT_PUBLIC_KEY, AUTH_JWT_PRIVATE_KEY, AUTH_RAOIDC_CLIENT_ID);

  const userInfo: UserinfoResponse = {
    userinfo_token: encryptedUserinfoToken,
  };

  return Response.json(userInfo);
}

//
// RAOIDC `/validatesession` endpoint mock
// (note: this is not a standard OIDC endpoint)
//
function handleValidateSessionRequest(): Response {
  return Response.json(true);
}

/**
 * @see https://openid.net/specs/openid-connect-core-1_0.html#AuthorizationEndpoint
 */
function handleMockAuthorizeRequest({ context, serverConfig, url }: Pick<Route.LoaderArgs, 'context' | 'url'> & { serverConfig: RaoidcServerConfig }): Response {
  const { appContainer } = context.get(appContext);
  const log = createLogger('oidc.$/handleMockAuthorizeRequest');
  log.debug('Handling (mock) RAOIDC authorize request');
  const instrumentationService = appContainer.get(TYPES.InstrumentationService);
  instrumentationService.createCounter('auth.authorize.requests').add(1);

  const { MOCK_AUTH_ALLOWED_REDIRECTS } = serverConfig;
  const isValidRedirectUri = (val: string): boolean => MOCK_AUTH_ALLOWED_REDIRECTS.includes(val);

  const searchParamsSchema = z.object({
    clientId: z.string().nonempty().max(64),
    codeChallenge: z.string().min(43).max(128),
    codeChallengeMethod: z.enum(['S256']),
    nonce: z.string().min(8).max(64),
    redirectUri: z.string().refine(isValidRedirectUri),
    responseType: z.enum(['code']),
    scope: z.enum(['openid profile']),
    state: z.string().min(8).max(256),
  });

  const searchParams = url.searchParams;

  const result = searchParamsSchema.safeParse({
    clientId: searchParams.get('client_id'),
    codeChallenge: searchParams.get('code_challenge'),
    codeChallengeMethod: searchParams.get('code_challenge_method'),
    nonce: searchParams.get('nonce'),
    redirectUri: searchParams.get('redirect_uri'),
    responseType: searchParams.get('response_type'),
    scope: searchParams.get('scope'),
    state: searchParams.get('state'),
  });

  if (!result.success) {
    log.debug('Invalid mock authorization request', { [ATTR_ERROR_TYPE]: 'invalid_mock_authorization_request' });
    instrumentationService.createCounter('auth.authorize.requests.invalid').add(1);

    return Response.json(JSON.stringify(z.flattenError(result.error).fieldErrors), { status: 400 });
  }

  const code = generateRandomString(16);
  rememberMockAuthCodeNonce(code, result.data.nonce);

  const redirectUri = new URL(result.data.redirectUri);
  redirectUri.searchParams.set('code', code);
  redirectUri.searchParams.set('state', result.data.state);

  log.debug('Mock login successful; redirecting to callback', { [ATTR_URL_PATH]: redirectUri.pathname });
  return redirectDocument(redirectUri.href);
}

/**
 * Creates an encrypted access token in JWE format.
 */
async function generateAccessToken(serverPublicKey: string, serverPrivateKey: Redacted.Redacted<string>): Promise<string> {
  const accessTokenPayload = {/* intentionally left blank */};

  // oxfmt-ignore
  const accessToken = await new SignJWT(accessTokenPayload)
    .setProtectedHeader({ alg: 'PS256', kid: '00000000-0000-0000-0000-000000000000' })
    .sign(await generateCryptoKey(Redacted.value(serverPrivateKey), 'sign'));

  // oxfmt-ignore
  return await new CompactEncrypt(new TextEncoder().encode(accessToken))
    .setProtectedHeader({ alg: 'RSA-OAEP-256', enc: 'A256GCM' })
    .encrypt(await generateCryptoKey(serverPublicKey, 'encrypt'));
}

/**
 * Creates an encrypted ID token in JWE format.
 */
async function generateIdToken(clientPublicKey: string, serverPrivateKey: Redacted.Redacted<string>, clientId: string, nonce: string): Promise<string> {
  const idTokenPayload = {
    aud: clientId,
    iss: 'GC-ECAS-MOCK',
    nonce,
    sid: '00000000-0000-0000-0000-000000000000',
    //TODO We would need a future PR that would allow a caller to specify this user sub.
    sub: '76c48130-e1d4-4c2f-8dd0-1c17f9bbb4f6',
  };

  // oxfmt-ignore
  const idToken = await new SignJWT(idTokenPayload)
    .setProtectedHeader({ alg: 'PS256', kid: '00000000-0000-0000-0000-000000000000' })
    .sign(await generateCryptoKey(Redacted.value(serverPrivateKey), 'sign'));

  // oxfmt-ignore
  return await new CompactEncrypt(new TextEncoder().encode(idToken))
    .setProtectedHeader({ alg: 'RSA-OAEP-256', enc: 'A256GCM' })
    .encrypt(await generateCryptoKey(clientPublicKey, 'encrypt'));
}

/**
 * Creates an encrypted userinfo token in JWE format.
 */
async function generateUserInfoToken(clientPublicKey: string, serverPrivateKey: Redacted.Redacted<string>, clientId: string): Promise<string> {
  const userinfoTokenPayload = {
    aud: clientId,
    birthdate: '2000-01-01',
    iss: 'GC-ECAS-MOCK',
    locale: 'en-CA',
    sid: '00000000-0000-0000-0000-000000000000',
    sin: '800000408',
    //TODO We would need a future PR that would allow a caller to specify this user sub.
    sub: '76c48130-e1d4-4c2f-8dd0-1c17f9bbb4f6',
  };

  // oxfmt-ignore
  const userinfoToken = await new SignJWT(userinfoTokenPayload)
    .setProtectedHeader({ alg: 'PS256', kid: '00000000-0000-0000-0000-000000000000' })
    .sign(await generateCryptoKey(Redacted.value(serverPrivateKey), 'sign'));

  // oxfmt-ignore
  return await new CompactEncrypt(new TextEncoder().encode(userinfoToken))
    .setProtectedHeader({ alg: 'RSA-OAEP-256', enc: 'A256GCM' })
    .encrypt(await generateCryptoKey(clientPublicKey, 'encrypt'));
}
