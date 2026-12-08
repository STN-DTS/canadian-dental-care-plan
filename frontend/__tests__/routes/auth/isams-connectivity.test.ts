// @vitest-environment node
import { RouterContextProvider } from 'react-router';

import { Option, Redacted } from 'effect';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { AppContainerProvider } from '~/.server/app-container-provider';
import type { AccountMapperService } from '~/.server/auth/account-mapper-service';
import type { AuthClient } from '~/.server/auth/auth-client';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import { contextStorageMiddleware } from '~/.server/middlewares/context-storage';
import type { InstrumentationService } from '~/.server/observability/instrumentation-service';
import type { Session } from '~/.server/web/session';
import { HttpStatusCodes } from '~/constants/http-status-codes';
import { AppError } from '~/errors/app-error';
import { ErrorCodes } from '~/errors/error-codes';
import { loader as callbackLoader } from '~/routes/auth/callback';
import { loader as loginLoader } from '~/routes/auth/login';
import { routes as authRoutes } from '~/routes/auth/routes';

const signinValues = { state: 'synthetic-state', nonce: 'synthetic-nonce', codeVerifier: 'synthetic-verifier' };
const redirectUri = 'https://cdcp.example.test/auth/callback';
const authUrl = new URL('https://isams.example.test/oauth2/authorize?client_id=cdcp');

function createArgs(provider: 'raoidc' | 'isams', path: string, search = '') {
  const serverConfig = { AUTH_PROVIDER: provider } as unknown as ServerConfig;
  const authClient = mock<AuthClient>();
  const accountMapperService = mock<AccountMapperService>();
  accountMapperService.getUserInfo.mockResolvedValue({
    applicationGuid: 'synthetic-app-guid',
    sin: Redacted.make('900000001'),
    uid: Option.some('synthetic-uid'),
  });
  const instrumentationService = mock<InstrumentationService>();
  instrumentationService.createCounter.mockReturnValue({ add: vi.fn() } as unknown as ReturnType<InstrumentationService['createCounter']>);

  const services = new Map<unknown, unknown>([
    [TYPES.ServerConfig, serverConfig],
    [TYPES.AuthClient, authClient],
    [TYPES.AccountMapperService, accountMapperService],
    [TYPES.InstrumentationService, instrumentationService],
  ]);
  const appContainer = mock<AppContainerProvider>();
  appContainer.get.mockImplementation(((id: unknown) => services.get(id)) as AppContainerProvider['get']);

  const session = mock<Session>({ id: 'session-id' });
  session.find.mockReturnValue(Option.none());

  const context = new RouterContextProvider();
  context.set(appContext, { appContainer, session });

  const url = new URL(`https://cdcp.example.test/auth/${path}${search}`);
  const args = { context, params: {}, request: new Request(url), url, pattern: `/auth/${path}` };

  return { args, authClient, accountMapperService, session };
}

async function runLoginLoader(args: ReturnType<typeof createArgs>['args']) {
  return await contextStorageMiddleware(args, async () => await loginLoader(args));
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

  it('registers explicit non-localized auth routes for login, callback, and logout', () => {
    expect(authRoutes.map((route) => ({ path: route.path, file: route.file }))).toEqual([
      { path: '/auth/login', file: 'routes/auth/login.ts' },
      { path: '/auth/login/raoidc', file: 'routes/auth/login.ts' },
      { path: '/auth/callback', file: 'routes/auth/callback.ts' },
      { path: '/auth/callback/raoidc', file: 'routes/auth/callback.ts' },
      { path: '/auth/logout', file: 'routes/auth/logout.ts' },
    ]);
  });

  it('dispatches /auth/login to RAOIDC when AUTH_PROVIDER=raoidc', async () => {
    const { args, authClient, session } = createArgs('raoidc', 'login', '?returnto=/en/protected');
    authClient.generateSigninRequest.mockResolvedValue({ authUrl, ...signinValues });

    const response = (await runLoginLoader(args)) as Response;

    expect(authClient.generateSigninRequest).toHaveBeenCalledExactlyOnceWith('https://cdcp.example.test/auth/callback/raoidc');
    expect(response.headers.get('Location')).toBe(authUrl.href);
    expect(session.set).toHaveBeenCalledWith('authReturnUrl', '/en/protected');
    expect(session.set).toHaveBeenCalledWith('authNonce', signinValues.nonce);
  });

  it('does not create a session when the RAOIDC callback returns an iSAMS result', async () => {
    const { args, authClient, session } = createArgs('raoidc', 'callback/raoidc', '?code=synthetic-code&state=synthetic-state');
    withSigninValues(session);
    authClient.handleCallback.mockResolvedValue({
      outcome: 'authenticated',
      provider: 'isams',
      issuer: 'https://isams.example.test/oauth2',
      userInfoVerified: true,
      hasVerifiedClaims: false,
      accessToken: 'synthetic-access-token',
    });

    await expect(callbackLoader(args)).rejects.toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CALLBACK_UNEXPECTED_OUTCOME });
    expect(session.set).not.toHaveBeenCalled();
  });

  describe('login (isams)', () => {
    it('uses the registered redirect URI, regenerates the session, stores the sign-in values and redirects to the provider', async () => {
      const { args, authClient, session } = createArgs('isams', 'login', '?returnto=/en/protected');
      authClient.generateSigninRequest.mockResolvedValue({ authUrl, ...signinValues });

      const response = (await runLoginLoader(args)) as Response;

      expect(authClient.generateSigninRequest).toHaveBeenCalledExactlyOnceWith(redirectUri);
      expect(response.headers.get('Location')).toBe(authUrl.href);
      expect(session.regenerate).toHaveBeenCalledBefore(session.set);
      expect(session.set).toHaveBeenCalledTimes(4);
      expect(session.set).toHaveBeenCalledWith('authCodeVerifier', signinValues.codeVerifier);
      expect(session.set).toHaveBeenCalledWith('authReturnUrl', '/en/protected');
      expect(session.set).toHaveBeenCalledWith('authNonce', signinValues.nonce);
      expect(session.set).toHaveBeenCalledWith('authState', signinValues.state);
    });

    it('rejects an unsafe returnto URL with 400 without calling the provider', async () => {
      const { args, authClient, session } = createArgs('isams', 'login', '?returnto=//evil.example.test');

      const response = (await runLoginLoader(args)) as Response;

      expect(response.status).toBe(400);
      expect(authClient.generateSigninRequest).not.toHaveBeenCalled();
      expect(session.regenerate).not.toHaveBeenCalled();
      expect(session.set).not.toHaveBeenCalled();
    });
  });

  describe('callback (isams)', () => {
    it('returns 404 for /auth/callback/raoidc without clearing in-flight iSAMS session values', async () => {
      const { args, authClient, session } = createArgs('isams', 'callback/raoidc', '?code=synthetic-code&state=synthetic-state');
      withSigninValues(session);

      const response = (await callbackLoader(args)) as Response;

      expect(response.status).toBe(404);
      expect(authClient.handleCallback).not.toHaveBeenCalled();
      expect(session.unset).not.toHaveBeenCalled();
    });

    it('queries AccountMapper on iSAMS callback and returns the diagnostic result without leaking token or SIN', async () => {
      const { args, authClient, accountMapperService, session } = createArgs('isams', 'callback', '?code=synthetic-code&state=synthetic-state');
      withSigninValues(session);
      authClient.handleCallback.mockResolvedValue({
        outcome: 'authenticated',
        provider: 'isams',
        issuer: 'https://isams.example.test/oauth2',
        userInfoVerified: true,
        hasVerifiedClaims: true,
        accessToken: 'synthetic-access-token',
      });

      const response = (await callbackLoader(args)) as Response;
      const body = await response.text();

      expect(authClient.handleCallback).toHaveBeenCalledWith({ requestUrl: args.url, codeVerifier: signinValues.codeVerifier, expectedNonce: signinValues.nonce, expectedState: signinValues.state, redirectUri });
      expect(accountMapperService.getUserInfo).toHaveBeenCalledExactlyOnceWith({ accessToken: Redacted.make('synthetic-access-token') });
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(JSON.parse(body)).toEqual({ outcome: 'authenticated', authenticated: false, issuer: 'https://isams.example.test/oauth2', userInfoVerified: true, hasVerifiedClaims: true, verifiedAt: expect.any(String) });
      expect(body).not.toContain('synthetic-access-token');
      expect(body).not.toContain('synthetic-app-guid');
      expect(body).not.toContain('900000001');
      expectSigninValuesCleared(session);
      expect(session.set).not.toHaveBeenCalled();
    });

    it('clears sign-in values and propagates AccountMapper AppErrors', async () => {
      const { args, authClient, accountMapperService, session } = createArgs('isams', 'callback', '?code=synthetic-code&state=synthetic-state');
      withSigninValues(session);
      authClient.handleCallback.mockResolvedValue({
        outcome: 'authenticated',
        provider: 'isams',
        issuer: 'https://isams.example.test/oauth2',
        userInfoVerified: true,
        hasVerifiedClaims: true,
        accessToken: 'synthetic-access-token',
      });
      accountMapperService.getUserInfo.mockRejectedValue(
        new AppError('iSAMS AccountMapper request failed.', ErrorCodes.AUTH_OIDC_CONNECTIVITY_ACCOUNT_MAPPER_FETCH_FAILED, {
          httpStatusCode: HttpStatusCodes.BAD_GATEWAY,
          correlationId: 'correlation-id',
          meta: { reason: 'account_mapper_http_503' },
        }),
      );

      await expect(callbackLoader(args)).rejects.toMatchObject({
        errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_ACCOUNT_MAPPER_FETCH_FAILED,
        httpStatusCode: HttpStatusCodes.BAD_GATEWAY,
        meta: { reason: 'account_mapper_http_503' },
      });
      expectSigninValuesCleared(session);
      expect(session.set).not.toHaveBeenCalled();
    });

    it('rejects an authenticated RAOIDC outcome instead of treating it as iSAMS connectivity', async () => {
      const { args, authClient, session } = createArgs('isams', 'callback', '?code=synthetic-code&state=synthetic-state');
      withSigninValues(session);
      authClient.handleCallback.mockResolvedValue({ outcome: 'authenticated', provider: 'raoidc', accessToken: 'access-token', idToken: {} as never, userInfoToken: {} as never });

      await expect(callbackLoader(args)).rejects.toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CALLBACK_UNEXPECTED_OUTCOME });
      expect(session.set).not.toHaveBeenCalled();
    });

    it.each(['authCodeVerifier', 'authNonce', 'authState'])('rejects a callback when %s is missing from the session', async (missingKey) => {
      const { args, authClient, session } = createArgs('isams', 'callback', '?code=synthetic-code&state=synthetic-state');
      withSigninValues(
        session,
        Object.keys(sessionValues).filter((key) => key !== missingKey),
      );

      await expect(callbackLoader(args)).rejects.toMatchObject({
        errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_CALLBACK_INVALID,
        httpStatusCode: HttpStatusCodes.BAD_REQUEST,
        meta: { reason: 'authentication_callback_session_missing' },
      });
      expect(authClient.handleCallback).not.toHaveBeenCalled();
      expectSigninValuesCleared(session);
    });

    it('rejects a callback without a sign-in attempt in the session', async () => {
      const { args, authClient, session } = createArgs('isams', 'callback', '?code=synthetic-code&state=synthetic-state');

      await expect(callbackLoader(args)).rejects.toMatchObject({
        errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_CALLBACK_INVALID,
        httpStatusCode: HttpStatusCodes.BAD_REQUEST,
      });

      expect(authClient.handleCallback).not.toHaveBeenCalled();
      expect(session.set).not.toHaveBeenCalled();
    });

    it('clears the sign-in values when validation fails', async () => {
      const { args, authClient, session } = createArgs('isams', 'callback', '?code=synthetic-code&state=forged');
      withSigninValues(session);
      authClient.handleCallback.mockRejectedValue(new AppError('OIDC callback is invalid.', ErrorCodes.AUTH_OIDC_CONNECTIVITY_CALLBACK_INVALID, { httpStatusCode: HttpStatusCodes.BAD_REQUEST }));

      await expect(callbackLoader(args)).rejects.toMatchObject({
        errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_CALLBACK_INVALID,
        httpStatusCode: HttpStatusCodes.BAD_REQUEST,
      });

      expectSigninValuesCleared(session);
      expect(session.set).not.toHaveBeenCalled();
    });
  });
});
