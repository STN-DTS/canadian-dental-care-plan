// @vitest-environment node
import { RouterContextProvider } from 'react-router';

import { Option, Redacted } from 'effect';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { AppContainerProvider } from '~/.server/app-container-provider';
import type { AuthService } from '~/.server/auth/auth-service';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import { correlationIdContext } from '~/.server/context/correlation-context';
import type { Logger } from '~/.server/logging';
import * as logging from '~/.server/logging';
import { contextStorageMiddleware } from '~/.server/middlewares/context-storage';
import type { InstrumentationService } from '~/.server/observability/instrumentation-service';
import type { Session } from '~/.server/web/session';
import { HttpStatusCodes } from '~/constants/http-status-codes';
import { AppError } from '~/errors/app-error';
import { ErrorCodes } from '~/errors/error-codes';
import { loader } from '~/routes/auth/$';

const signinValues = { state: 'synthetic-state', nonce: 'synthetic-nonce', codeVerifier: 'synthetic-verifier' };
const redirectUri = 'https://cdcp.example.test/auth/callback';
const authUrl = new URL('https://isams.example.test/oauth2/authorize?client_id=cdcp');

function createArgs(provider: 'raoidc' | 'isams', slug: string, search = '') {
  const serverConfig = { AUTH_PROVIDER: provider, AUTH_ISAMS_REDIRECT_URI: redirectUri } as unknown as ServerConfig;
  const authService = mock<AuthService>();
  const instrumentationService = mock<InstrumentationService>();
  instrumentationService.createCounter.mockReturnValue({ add: vi.fn() } as unknown as ReturnType<InstrumentationService['createCounter']>);

  const services = new Map<unknown, unknown>([
    [TYPES.ServerConfig, serverConfig],
    [TYPES.AuthService, authService],
    [TYPES.InstrumentationService, instrumentationService],
  ]);
  const appContainer = mock<AppContainerProvider>();
  appContainer.get.mockImplementation(((id: unknown) => services.get(id)) as AppContainerProvider['get']);

  const session = mock<Session>({ id: 'session-id' });
  session.find.mockReturnValue(Option.none());

  const context = new RouterContextProvider();
  context.set(appContext, { appContainer, session });

  const url = new URL(`https://cdcp.example.test/auth/${slug}${search}`);
  const args = { context, params: { '*': slug }, request: new Request(url), url, pattern: '/auth/*' } as Parameters<typeof loader>[0];

  return { args, authService, session };
}

const sessionValues: Record<string, string> = { authCodeVerifier: signinValues.codeVerifier, authNonce: signinValues.nonce, authState: signinValues.state };

function withSigninValues(session: Session, keys = Object.keys(sessionValues)) {
  vi.mocked(session.find).mockImplementation(((key: string) => (keys.includes(key) ? Option.some(sessionValues[key]) : Option.none())) as Session['find']);
}

function expectSigninValuesCleared(session: Session) {
  expect(session.unset).toHaveBeenCalledWith('authCodeVerifier');
  expect(session.unset).toHaveBeenCalledWith('authNonce');
  expect(session.unset).toHaveBeenCalledWith('authState');
}

describe('auth loader', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('redirects /auth/login to /auth/login/raoidc when AUTH_PROVIDER=raoidc', async () => {
    const { args } = createArgs('raoidc', 'login', '?returnto=/en/protected');

    const response = (await loader(args)) as Response;

    expect(new URL(response.headers.get('Location') ?? '').pathname).toBe('/auth/login/raoidc');
  });

  it.each([
    ['isams', 'login/raoidc'],
    ['isams', 'callback/raoidc'],
    ['isams', 'login/oidc'],
    ['isams', 'callback/oidc'],
    ['isams', 'login/isams'],
    ['isams', 'callback/isams'],
    ['raoidc', 'callback'],
    ['raoidc', 'login/oidc'],
    ['raoidc', 'callback/oidc'],
    ['raoidc', 'login/isams'],
    ['raoidc', 'callback/isams'],
  ] as const)('with AUTH_PROVIDER=%s returns 404 for %s without calling the provider', async (provider, slug) => {
    const { args, authService } = createArgs(provider, slug);

    const response = (await loader(args)) as Response;

    expect(response.status).toBe(404);
    expect(authService.generateSigninRequest).not.toHaveBeenCalled();
    expect(authService.handleCallback).not.toHaveBeenCalled();
  });

  it('does not create a session when the RAOIDC callback returns a connectivity result', async () => {
    const { args, authService, session } = createArgs('raoidc', 'callback/raoidc', '?code=synthetic-code&state=synthetic-state');
    withSigninValues(session);
    authService.handleCallback.mockResolvedValue({ outcome: 'connectivity-verified', authenticated: false, issuer: 'https://isams.example.test/oauth2', userInfoVerified: true, hasVerifiedClaims: false, account: Option.none() });

    await expect(loader(args)).rejects.toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CALLBACK_UNEXPECTED_OUTCOME });
    expect(session.set).not.toHaveBeenCalled();
  });

  describe('login (isams)', () => {
    it('uses the registered redirect URI, regenerates the session, stores the sign-in values and redirects to the provider', async () => {
      const { args, authService, session } = createArgs('isams', 'login', '?returnto=/en/protected');
      authService.generateSigninRequest.mockResolvedValue({ authUrl, ...signinValues });

      const response = (await loader(args)) as Response;

      expect(authService.generateSigninRequest).toHaveBeenCalledExactlyOnceWith(redirectUri);
      expect(response.headers.get('Location')).toBe(authUrl.href);
      expect(session.regenerate).toHaveBeenCalledBefore(session.set);
      expect(session.set).toHaveBeenCalledTimes(3);
      expect(session.set).toHaveBeenCalledWith('authCodeVerifier', signinValues.codeVerifier);
      expect(session.set).toHaveBeenCalledWith('authNonce', signinValues.nonce);
      expect(session.set).toHaveBeenCalledWith('authState', signinValues.state);
    });

    it('fails without storing anything when the provider returns no nonce', async () => {
      const { args, authService, session } = createArgs('isams', 'login');
      authService.generateSigninRequest.mockResolvedValue({ authUrl, codeVerifier: signinValues.codeVerifier, state: signinValues.state });

      const response = (await loader(args)) as Response;

      expect(response.status).toBe(500);
      expect(session.set).not.toHaveBeenCalled();
    });
  });

  describe('callback (isams)', () => {
    it('returns the diagnostic result without creating an authenticated session', async () => {
      const { args, authService, session } = createArgs('isams', 'callback', '?code=synthetic-code&state=synthetic-state');
      withSigninValues(session);
      authService.handleCallback.mockResolvedValue({
        outcome: 'connectivity-verified',
        authenticated: false,
        issuer: 'https://isams.example.test/oauth2',
        userInfoVerified: true,
        hasVerifiedClaims: true,
        account: Option.some({ applicationGuid: 'synthetic-app-guid', sin: Redacted.make('900000001'), uid: Option.some('synthetic-uid') }),
      });

      const response = (await loader(args)) as Response;

      expect(authService.handleCallback).toHaveBeenCalledWith({ requestUrl: args.url, codeVerifier: signinValues.codeVerifier, expectedNonce: signinValues.nonce, expectedState: signinValues.state, redirectUri });
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(await response.json()).toEqual({ outcome: 'connectivity-verified', authenticated: false, issuer: 'https://isams.example.test/oauth2', userInfoVerified: true, hasVerifiedClaims: true, verifiedAt: expect.any(String) });
      expectSigninValuesCleared(session);
      expect(session.set).not.toHaveBeenCalled();
    });

    it('rejects an authenticated outcome instead of treating it as connectivity', async () => {
      const { args, authService, session } = createArgs('isams', 'callback', '?code=synthetic-code&state=synthetic-state');
      withSigninValues(session);
      authService.handleCallback.mockResolvedValue({ outcome: 'authenticated', accessToken: 'access-token', idToken: {} as never, userInfoToken: {} as never });

      const response = (await loader(args)) as Response;

      expect(response.status).toBe(500);
      expect(await response.json()).toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CALLBACK_UNEXPECTED_OUTCOME });
      expect(session.set).not.toHaveBeenCalled();
    });

    it.each(['authCodeVerifier', 'authNonce', 'authState'])('rejects a callback when %s is missing from the session', async (missingKey) => {
      const { args, authService, session } = createArgs('isams', 'callback', '?code=synthetic-code&state=synthetic-state');
      withSigninValues(
        session,
        Object.keys(sessionValues).filter((key) => key !== missingKey),
      );

      const response = (await loader(args)) as Response;

      expect(response.status).toBe(400);
      expect(authService.handleCallback).not.toHaveBeenCalled();
      expectSigninValuesCleared(session);
    });

    it('rejects a callback without a sign-in attempt in the session', async () => {
      const { args, authService, session } = createArgs('isams', 'callback', '?code=synthetic-code&state=synthetic-state');

      const response = (await loader(args)) as Response;

      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ name: 'AppError', errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_CALLBACK_INVALID, correlationId: '' });

      expect(authService.handleCallback).not.toHaveBeenCalled();
      expect(session.set).not.toHaveBeenCalled();
    });

    it('clears the sign-in values when validation fails', async () => {
      const { args, authService, session } = createArgs('isams', 'callback', '?code=synthetic-code&state=forged');
      withSigninValues(session);
      authService.handleCallback.mockRejectedValue(new AppError('OIDC callback is invalid.', ErrorCodes.AUTH_OIDC_CONNECTIVITY_CALLBACK_INVALID, { httpStatusCode: HttpStatusCodes.BAD_REQUEST }));

      const response = (await loader(args)) as Response;

      expect(response.status).toBe(400);

      expectSigninValuesCleared(session);
      expect(session.set).not.toHaveBeenCalled();
    });
  });

  describe('iSAMS error responses', () => {
    it.each([
      [HttpStatusCodes.BAD_GATEWAY, 'error', 'warn'],
      [HttpStatusCodes.BAD_REQUEST, 'warn', 'error'],
    ] as const)('logs a %i iSAMS failure at %s level', async (status, expectedLevel, otherLevel) => {
      const logger = mock<Logger>();
      vi.spyOn(logging, 'createLogger').mockReturnValue(logger);
      const { args, authService } = createArgs('isams', 'login');
      authService.generateSigninRequest.mockRejectedValue(new AppError('OIDC request failed.', ErrorCodes.AUTH_OIDC_CONNECTIVITY_DISCOVERY_FAILED, { httpStatusCode: status, correlationId: 'correlation-id' }));

      await loader(args);

      expect(logger[expectedLevel]).toHaveBeenCalledWith('OIDC request failed', expect.objectContaining({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_DISCOVERY_FAILED, correlationId: 'correlation-id' }));
      expect(logger[otherLevel]).not.toHaveBeenCalled();
    });

    it.each([
      ['login', ''],
      ['callback', '?code=synthetic-code&state=synthetic-state'],
    ])('returns the configured status and only public details for an AppError from %s', async (slug, search) => {
      const { args, authService, session } = createArgs('isams', slug, search);
      withSigninValues(session);
      const failure = new AppError('OIDC token exchange failed.', ErrorCodes.AUTH_OIDC_CONNECTIVITY_TOKEN_EXCHANGE_FAILED, { httpStatusCode: HttpStatusCodes.BAD_GATEWAY, correlationId: 'correlation-id' });
      authService.generateSigninRequest.mockRejectedValue(failure);
      authService.handleCallback.mockRejectedValue(failure);

      const response = (await loader(args)) as Response;
      const body = await response.text();

      expect(response.status).toBe(502);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(JSON.parse(body)).toEqual({ name: 'AppError', errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_TOKEN_EXCHANGE_FAILED, correlationId: 'correlation-id' });
      expect(body).not.toContain('token exchange failed');
    });

    it('logs the service failure reason once as the error type', async () => {
      const logger = mock<Logger>();
      vi.spyOn(logging, 'createLogger').mockReturnValue(logger);
      const { args, authService } = createArgs('isams', 'login');
      authService.generateSigninRequest.mockRejectedValue(new AppError('OIDC discovery failed.', ErrorCodes.AUTH_OIDC_CONNECTIVITY_DISCOVERY_FAILED, { httpStatusCode: HttpStatusCodes.BAD_GATEWAY, meta: { reason: 'OAUTH_RESPONSE_IS_NOT_CONFORM' } }));

      await loader(args);

      expect(logger.error).toHaveBeenCalledExactlyOnceWith('OIDC request failed', expect.objectContaining({ 'error.type': 'OAUTH_RESPONSE_IS_NOT_CONFORM', errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_DISCOVERY_FAILED }));
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it('includes the request correlation ID in the missing-session error response and log', async () => {
      const logger = mock<Logger>();
      vi.spyOn(logging, 'createLogger').mockReturnValue(logger);
      const { args } = createArgs('isams', 'callback', '?code=synthetic-code&state=synthetic-state');
      args.context.set(correlationIdContext, 'request-correlation-id');

      const response = (await contextStorageMiddleware(args, async () => (await loader(args)) as Response)) as Response;

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_CALLBACK_INVALID, correlationId: 'request-correlation-id' });
      expect(logger.warn).toHaveBeenCalledWith('OIDC request failed', expect.objectContaining({ correlationId: 'request-correlation-id', 'error.type': 'authentication_callback_session_missing' }));
    });

    it('rethrows errors that are not AppErrors', async () => {
      const { args, authService } = createArgs('isams', 'login');
      const failure = new Error('unexpected');
      authService.generateSigninRequest.mockRejectedValue(failure);

      await expect(loader(args)).rejects.toBe(failure);
    });
  });
});
