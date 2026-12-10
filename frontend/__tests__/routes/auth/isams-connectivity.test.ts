// @vitest-environment node
import { RouterContextProvider } from 'react-router';

import { Option, Redacted } from 'effect';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { AppContainerProvider } from '~/.server/app-container-provider';
import { AUDIT_EVENT_AUTH_SESSION_CREATED } from '~/.server/audit/audit-event-ids';
import type { AuditService } from '~/.server/audit/audit-service';
import type { AccountMapperService } from '~/.server/auth/account-mapper-service';
import type { AuthClient } from '~/.server/auth/auth-client';
import type { AuthSessionIndex } from '~/.server/auth/auth-session-index';
import type { IsamsAuthenticatedCallbackResult } from '~/.server/auth/isams-auth-client';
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

const isamsCallbackResult: IsamsAuthenticatedCallbackResult = {
  accessToken: 'synthetic-access-token',
  accessTokenExpiresAt: 1_900_000_000_000,
  authTime: 1_899_999_000_000,
  hasVerifiedClaims: true,
  idToken: { sid: 'synthetic-sid', sub: 'synthetic-sub', locale: 'en-CA' },
  idTokenExpiresAt: 1_900_043_200_000,
  idTokenRaw: 'synthetic-id-token-jwt',
  issuer: 'https://isams.example.test/oauth2',
  outcome: 'authenticated',
  sessionMaxLifetimeSeconds: 43_200,
  ssoCorrelationId: 'synthetic-sso-correlation-id',
  userInfo: {
    sub: 'synthetic-sub',
    profile: { locale: 'en-CA' },
    verifiedClaims: { trustFramework: 'ca_gc_tf', assuranceLevel: 'ILoA2', birthdate: '1996-12-19' },
  },
  userInfoToken: {
    sub: 'synthetic-sub',
    locale: 'en-CA',
    birthdate: '1996-12-19',
  },
  userInfoVerified: true,
};

function createArgs(provider: 'raoidc' | 'isams', path: string, search = '') {
  const serverConfig = { AUTH_PROVIDER: provider, AUTH_ISAMS_SESSION_MAX_LIFETIME_SECONDS: 43_200 } as unknown as ServerConfig;
  const auditService = mock<AuditService>();
  const authClient = mock<AuthClient>({ callbackPathname: provider === 'isams' ? '/auth/callback' : '/auth/callback/raoidc' });
  const authSessionIndex = mock<AuthSessionIndex>();
  authSessionIndex.registerSession.mockResolvedValue(undefined);
  authSessionIndex.unregisterSession.mockResolvedValue(undefined);
  const accountMapperService = mock<AccountMapperService>();
  accountMapperService.getUserInfo.mockResolvedValue({
    applicationGuid: 'synthetic-app-guid',
    sin: Redacted.make('900000001'),
    uid: Option.some('synthetic-uid'),
  });
  const instrumentationService = mock<InstrumentationService>();
  instrumentationService.createCounter.mockReturnValue({ add: vi.fn() } as unknown as ReturnType<InstrumentationService['createCounter']>);

  const services = new Map<unknown, unknown>([
    [TYPES.AuditService, auditService],
    [TYPES.ServerConfig, serverConfig],
    [TYPES.AuthClient, authClient],
    ...(provider === 'isams'
      ? ([
          [TYPES.AuthSessionIndex, authSessionIndex],
          [TYPES.AccountMapperService, accountMapperService],
        ] as const)
      : []),
    [TYPES.InstrumentationService, instrumentationService],
  ]);
  const appContainer = mock<AppContainerProvider>();
  appContainer.get.mockImplementation(((id: unknown) => services.get(id)) as AppContainerProvider['get']);
  appContainer.find.mockImplementation(((id: unknown) => services.get(id)) as AppContainerProvider['find']);

  const session = mock<Session>({ id: 'session-id' });
  session.find.mockReturnValue(Option.none());

  const context = new RouterContextProvider();
  context.set(appContext, { appContainer, session });

  const url = new URL(`https://cdcp.example.test/auth/${path}${search}`);
  const args = { context, params: {}, request: new Request(url), url, pattern: `/auth/${path}` };

  return { args, auditService, authClient, authSessionIndex, accountMapperService, session };
}

async function runLoginLoader(args: ReturnType<typeof createArgs>['args']) {
  return await contextStorageMiddleware(args, async () => await loginLoader(args));
}

async function runCallbackLoader(args: ReturnType<typeof createArgs>['args']) {
  return await contextStorageMiddleware(args, async () => await callbackLoader(args));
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
      { path: '/auth/backchannel-logout', file: 'routes/auth/backchannel-logout.ts' },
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
    expect(session.set).not.toHaveBeenCalledWith('authMaxAge', expect.anything());
    expect(session.unset).not.toHaveBeenCalledWith('authMaxAge');
  });

  describe('login (isams)', () => {
    it('uses the registered redirect URI, stores the sign-in values including maxAge without rotating the session early, and redirects to the provider', async () => {
      const { args, authClient, session } = createArgs('isams', 'login', '?returnto=/en/protected');
      authClient.generateSigninRequest.mockResolvedValue({ authUrl, ...signinValues, maxAge: 1200 });

      const response = (await runLoginLoader(args)) as Response;

      expect(authClient.generateSigninRequest).toHaveBeenCalledExactlyOnceWith(redirectUri);
      expect(response.headers.get('Location')).toBe(authUrl.href);
      expect(session.regenerate).not.toHaveBeenCalled();
      expect(session.set).toHaveBeenCalledTimes(5);
      expect(session.set).toHaveBeenCalledWith('authCodeVerifier', signinValues.codeVerifier);
      expect(session.set).toHaveBeenCalledWith('authMaxAge', 1200);
      expect(session.set).toHaveBeenCalledWith('authReturnUrl', '/en/protected');
      expect(session.set).toHaveBeenCalledWith('authNonce', signinValues.nonce);
      expect(session.set).toHaveBeenCalledWith('authState', signinValues.state);
    });

    it('consumes authOmitMaxAge once and forwards omitMaxAge: true to generateSigninRequest', async () => {
      const { args, authClient, session } = createArgs('isams', 'login', '?returnto=/en/protected');
      session.find.mockImplementation(((key: string) => (key === 'authOmitMaxAge' ? Option.some(true) : Option.none())) as Session['find']);
      session.has.mockImplementation(((key: string) => key === 'authOmitMaxAge') as Session['has']);
      authClient.generateSigninRequest.mockResolvedValue({ authUrl, ...signinValues });

      await runLoginLoader(args);

      expect(session.unset).toHaveBeenCalledWith('authOmitMaxAge');
      expect(authClient.generateSigninRequest).toHaveBeenCalledExactlyOnceWith(redirectUri, { omitMaxAge: true });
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

      const response = (await runCallbackLoader(args)) as Response;

      expect(response.status).toBe(404);
      expect(authClient.handleCallback).not.toHaveBeenCalled();
      expect(session.unset).not.toHaveBeenCalled();
    });

    it('queries AccountMapper, persists iSAMS session data, audits login, and redirects to returnUrl', async () => {
      const { args, auditService, authClient, accountMapperService, session } = createArgs('isams', 'callback', '?code=synthetic-code&state=synthetic-state');
      vi.mocked(session.find).mockImplementation(((key: string) => {
        if (key === 'authReturnUrl') {
          return Option.some('/en/protected');
        }

        if (key === 'authMaxAge') {
          return Option.some(1200);
        }

        return key in sessionValues ? Option.some(sessionValues[key]) : Option.none();
      }) as Session['find']);
      authClient.handleCallback.mockResolvedValue(isamsCallbackResult);

      const response = (await runCallbackLoader(args)) as Response;

      expect(authClient.handleCallback).toHaveBeenCalledWith({
        requestUrl: args.url,
        codeVerifier: signinValues.codeVerifier,
        expectedMaxAge: 1200,
        expectedNonce: signinValues.nonce,
        expectedState: signinValues.state,
        redirectUri,
      });
      expect(accountMapperService.getUserInfo).toHaveBeenCalledExactlyOnceWith({
        accessToken: Redacted.make('synthetic-access-token'),
        ssoCorrelationId: 'synthetic-sso-correlation-id',
      });
      expect(response.status).toBe(302);
      expect(response.headers.get('Location')).toBe('/en/protected');
      expectSigninValuesCleared(session);
      expect(session.unset).toHaveBeenCalledWith('authMaxAge');
      expect(session.unset).toHaveBeenCalledWith('authReturnUrl');
      expect(session.regenerate).toHaveBeenCalledExactlyOnceWith({ preserveOriginalId: false });
      expect(session.regenerate).toHaveBeenCalledBefore(session.set);
      expect(session.set).toHaveBeenCalledWith('idToken', isamsCallbackResult.idToken);
      expect(session.set).toHaveBeenCalledWith('idTokenRaw', isamsCallbackResult.idTokenRaw);
      expect(session.set).toHaveBeenCalledWith('idTokenExpiresAt', isamsCallbackResult.idTokenExpiresAt);
      expect(session.set).toHaveBeenCalledWith('authTime', isamsCallbackResult.authTime);
      expect(session.set).toHaveBeenCalledWith('authLastActivityAt', expect.any(Number));
      expect(session.set).toHaveBeenCalledWith('authCeilingAt', expect.any(Number));
      expect(session.set).toHaveBeenCalledWith('userInfoToken', { sub: 'synthetic-sub', sin: '900000001', locale: 'en-CA', birthdate: '1996-12-19' });
      expect(session.set).toHaveBeenCalledWith('accessToken', 'synthetic-access-token');
      expect(session.set).toHaveBeenCalledWith('accessTokenExpiresAt', isamsCallbackResult.accessTokenExpiresAt);
      expect(session.set).toHaveBeenCalledWith('applicationGuid', 'synthetic-app-guid');
      expect(auditService.createAudit).toHaveBeenCalledExactlyOnceWith(AUDIT_EVENT_AUTH_SESSION_CREATED, {
        userId: 'synthetic-sub',
        ssoCorrelationId: 'synthetic-sso-correlation-id',
      });
    });

    it('omits ssoCorrelationId from AccountMapper and audit when absent on the iSAMS callback result', async () => {
      const { args, auditService, authClient, accountMapperService, session } = createArgs('isams', 'callback', '?code=synthetic-code&state=synthetic-state');
      withSigninValues(session);
      authClient.handleCallback.mockResolvedValue({ ...isamsCallbackResult, ssoCorrelationId: undefined });

      await runCallbackLoader(args);

      expect(accountMapperService.getUserInfo).toHaveBeenCalledExactlyOnceWith({ accessToken: Redacted.make('synthetic-access-token') });
      expect(auditService.createAudit).toHaveBeenCalledExactlyOnceWith(AUDIT_EVENT_AUTH_SESSION_CREATED, { userId: 'synthetic-sub' });
    });

    it('preserves originalId when the same iSAMS user re-authenticates and clears it for a different user', async () => {
      const sameUser = createArgs('isams', 'callback', '?code=synthetic-code&state=synthetic-state');
      vi.mocked(sameUser.session.find).mockImplementation(((key: string) => {
        if (key === 'idToken') {
          return Option.some({ sid: 'old-sid', sub: 'synthetic-sub' });
        }

        return key in sessionValues ? Option.some(sessionValues[key]) : Option.none();
      }) as Session['find']);
      sameUser.authClient.handleCallback.mockResolvedValue(isamsCallbackResult);

      await runCallbackLoader(sameUser.args);

      expect(sameUser.session.regenerate).toHaveBeenCalledExactlyOnceWith({ preserveOriginalId: true });
      expect(sameUser.session.save).toHaveBeenCalledBefore(sameUser.authSessionIndex.registerSession);
      expect(sameUser.authSessionIndex.registerSession).toHaveBeenCalledExactlyOnceWith({
        sessionId: 'session-id',
        storageId: 'session-id',
        sub: 'synthetic-sub',
        sid: 'synthetic-sid',
      });

      const differentUser = createArgs('isams', 'callback', '?code=synthetic-code&state=synthetic-state');
      vi.mocked(differentUser.session.find).mockImplementation(((key: string) => {
        if (key === 'idToken') {
          return Option.some({ sid: 'old-sid', sub: 'other-sub' });
        }

        return key in sessionValues ? Option.some(sessionValues[key]) : Option.none();
      }) as Session['find']);
      differentUser.authClient.handleCallback.mockResolvedValue(isamsCallbackResult);

      await runCallbackLoader(differentUser.args);

      expect(differentUser.session.regenerate).toHaveBeenCalledExactlyOnceWith({ preserveOriginalId: false });
    });

    it('preserves normalized userInfoToken without birthdate when provider omits unverified birthdate', async () => {
      const { args, authClient, session } = createArgs('isams', 'callback', '?code=synthetic-code&state=synthetic-state');
      withSigninValues(session);
      authClient.handleCallback.mockResolvedValue({
        ...isamsCallbackResult,
        userInfoToken: { sub: 'synthetic-sub', locale: 'en-CA' },
      });

      await runCallbackLoader(args);

      expect(session.set).toHaveBeenCalledWith('userInfoToken', { sub: 'synthetic-sub', sin: '900000001', locale: 'en-CA' });
    });

    it('fails closed before creating a session when AccountMapper is bound, sin is absent, and accessToken is missing', async () => {
      const { args, accountMapperService, auditService, authClient, session } = createArgs('isams', 'callback', '?code=synthetic-code&state=synthetic-state');
      withSigninValues(session);
      authClient.handleCallback.mockResolvedValue({
        outcome: 'authenticated',
        idToken: { sid: 'synthetic-sid', sub: 'synthetic-sub' },
        userInfoToken: { sub: 'synthetic-sub' },
      });

      await expect(runCallbackLoader(args)).rejects.toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_TOKEN_RESPONSE_INVALID });
      expect(accountMapperService.getUserInfo).not.toHaveBeenCalled();
      expect(session.regenerate).not.toHaveBeenCalled();
      expect(auditService.createAudit).not.toHaveBeenCalled();
    });

    it('does not write tokens when session.regenerate fails', async () => {
      const { args, authClient, session } = createArgs('isams', 'callback', '?code=synthetic-code&state=synthetic-state');
      withSigninValues(session);
      authClient.handleCallback.mockResolvedValue(isamsCallbackResult);
      const regenerateError = new Error('session store unavailable');
      vi.mocked(session.regenerate).mockRejectedValueOnce(regenerateError);

      await expect(runCallbackLoader(args)).rejects.toBe(regenerateError);
      expect(session.set).not.toHaveBeenCalled();
    });

    it('fails closed and destroys the saved session when back-channel logout index registration fails', async () => {
      const { args, authClient, authSessionIndex, session } = createArgs('isams', 'callback', '?code=synthetic-code&state=synthetic-state');
      withSigninValues(session);
      authClient.handleCallback.mockResolvedValue(isamsCallbackResult);
      const indexError = new Error('redis index write failed');
      authSessionIndex.registerSession.mockRejectedValueOnce(indexError);
      session.destroy.mockResolvedValueOnce(undefined);

      await expect(runCallbackLoader(args)).rejects.toBe(indexError);
      expect(session.save).toHaveBeenCalledOnce();
      expect(session.destroy).toHaveBeenCalledOnce();
    });

    it('does not clamp silent same-user re-auth to an already-expired prior id_token ceiling and fails closed if ceiling is already expired', async () => {
      vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T12:15:00Z') });
      const nowMs = Temporal.Now.instant().epochMilliseconds;

      // Silent SSO after a short 10-minute initial id_token expired, with auth_time still fresh (15m ago < 12h maxLifetime).
      const silentReauth = createArgs('isams', 'callback', '?code=synthetic-code&state=synthetic-state');
      vi.mocked(silentReauth.session.find).mockImplementation(((key: string) => {
        if (key === 'idToken') {
          return Option.some({ sid: 'old-sid', sub: 'synthetic-sub' });
        }

        if (key === 'authCeilingAt') {
          return Option.some(nowMs - 60_000);
        }

        return key in sessionValues ? Option.some(sessionValues[key]) : Option.none();
      }) as Session['find']);
      silentReauth.authClient.handleCallback.mockResolvedValue({
        ...isamsCallbackResult,
        authTime: nowMs - 15 * 60 * 1000,
        idTokenExpiresAt: nowMs + 10 * 60 * 1000,
      });

      await runCallbackLoader(silentReauth.args);
      expect(silentReauth.session.set).toHaveBeenCalledWith('authCeilingAt', nowMs + 10 * 60 * 1000);

      // Stale auth_time older than maxLifetime fails closed before saving or auditing.
      const staleAuth = createArgs('isams', 'callback', '?code=synthetic-code&state=synthetic-state');
      withSigninValues(staleAuth.session);
      staleAuth.authClient.handleCallback.mockResolvedValue({
        ...isamsCallbackResult,
        authTime: nowMs - 50_000 * 1000,
        idTokenExpiresAt: nowMs + 600 * 1000,
      });

      await expect(runCallbackLoader(staleAuth.args)).rejects.toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_TOKEN_RESPONSE_INVALID });
      expect(staleAuth.session.save).not.toHaveBeenCalled();
    });

    it('restarts login when iSAMS callback state does not match without clearing the active handshake', async () => {
      const { args, authClient, session } = createArgs('isams', 'callback', '?code=synthetic-code&state=forged');
      vi.mocked(session.find).mockImplementation(((key: string) => {
        if (key === 'authReturnUrl') {
          return Option.some('/en/protected');
        }

        return key in sessionValues ? Option.some(sessionValues[key]) : Option.none();
      }) as Session['find']);
      authClient.handleCallback.mockRejectedValue(new AppError('Authentication callback state does not match expected state', ErrorCodes.AUTH_OIDC_CALLBACK_STATE_MISMATCH, { httpStatusCode: HttpStatusCodes.BAD_REQUEST }));

      const response = await runCallbackLoader(args).catch((error: unknown) => error);

      expect(response).toBeInstanceOf(Response);
      expect((response as Response).status).toBe(302);
      expect((response as Response).headers.get('Location')).toBe('/auth/login?returnto=%2Fen%2Fprotected');
      expect(session.unset).not.toHaveBeenCalled();
      expect(session.set).not.toHaveBeenCalled();
    });

    it('clears sign-in values and propagates AccountMapper AppErrors without creating a session', async () => {
      const { args, authClient, accountMapperService, session } = createArgs('isams', 'callback', '?code=synthetic-code&state=synthetic-state');
      withSigninValues(session);
      authClient.handleCallback.mockResolvedValue(isamsCallbackResult);
      accountMapperService.getUserInfo.mockRejectedValue(
        new AppError('iSAMS AccountMapper request failed.', ErrorCodes.AUTH_OIDC_CONNECTIVITY_ACCOUNT_MAPPER_FETCH_FAILED, {
          httpStatusCode: HttpStatusCodes.BAD_GATEWAY,
          correlationId: 'correlation-id',
          meta: { reason: 'account_mapper_http_503' },
        }),
      );

      await expect(runCallbackLoader(args)).rejects.toMatchObject({
        errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_ACCOUNT_MAPPER_FETCH_FAILED,
        httpStatusCode: HttpStatusCodes.BAD_GATEWAY,
        meta: { reason: 'account_mapper_http_503' },
      });
      expectSigninValuesCleared(session);
      expect(session.set).not.toHaveBeenCalled();
    });

    it.each(['authCodeVerifier', 'authNonce', 'authState'])('restarts login when %s is missing from the session', async (missingKey) => {
      const { args, authClient, session } = createArgs('isams', 'callback', '?code=synthetic-code&state=synthetic-state');
      withSigninValues(
        session,
        Object.keys(sessionValues).filter((key) => key !== missingKey),
      );

      const response = await runCallbackLoader(args).catch((error: unknown) => error);

      expect(response).toBeInstanceOf(Response);
      expect((response as Response).status).toBe(302);
      expect((response as Response).headers.get('Location')).toBe('/auth/login?returnto=%2F');
      expect(authClient.handleCallback).not.toHaveBeenCalled();
      expectSigninValuesCleared(session);
    });

    it('restarts login when there is no sign-in attempt in the session', async () => {
      const { args, authClient, session } = createArgs('isams', 'callback', '?code=synthetic-code&state=synthetic-state');

      const response = await runCallbackLoader(args).catch((error: unknown) => error);

      expect(response).toBeInstanceOf(Response);
      expect((response as Response).status).toBe(302);
      expect((response as Response).headers.get('Location')).toBe('/auth/login?returnto=%2F');
      expect(authClient.handleCallback).not.toHaveBeenCalled();
      expect(session.set).not.toHaveBeenCalled();
    });

    it('clears the sign-in values when a matched-state callback fails validation', async () => {
      const { args, authClient, session } = createArgs('isams', 'callback', '?state=synthetic-state');
      withSigninValues(session);
      authClient.handleCallback.mockRejectedValue(new AppError('OIDC callback is invalid.', ErrorCodes.AUTH_OIDC_CONNECTIVITY_CALLBACK_INVALID, { httpStatusCode: HttpStatusCodes.BAD_REQUEST }));

      await expect(runCallbackLoader(args)).rejects.toMatchObject({
        errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_CALLBACK_INVALID,
        httpStatusCode: HttpStatusCodes.BAD_REQUEST,
      });

      expectSigninValuesCleared(session);
      expect(session.set).not.toHaveBeenCalled();
    });
  });
});
