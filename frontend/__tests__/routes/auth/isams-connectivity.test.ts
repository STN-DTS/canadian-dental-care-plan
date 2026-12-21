// @vitest-environment node
import { RouterContextProvider } from 'react-router';

import { Option, Redacted, Result } from 'effect';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { AppContainerProvider } from '~/.server/app-container-provider';
import { AUDIT_EVENT_AUTH_SESSION_CREATED } from '~/.server/audit/audit-event-ids';
import type { AuditService } from '~/.server/audit/audit-service';
import type { AccountMapperService } from '~/.server/auth/account-mapper-service';
import type { AuthClient } from '~/.server/auth/auth-client';
import { AuthCookieConfig } from '~/.server/auth/auth-cookie-config';
import { AuthHandshakeConfig } from '~/.server/auth/auth-handshake-config';
import { DEFAULT_AUTH_HANDSHAKE_MAX_COOKIES, DEFAULT_AUTH_HANDSHAKE_TTL_SECONDS } from '~/.server/auth/auth-handshake-config-schema';
import { DefaultAuthHandshakeCookieService } from '~/.server/auth/auth-handshake-cookie-service';
import { AuthHandshakeNotFoundError } from '~/.server/auth/auth-handshake-store';
import type { AuthHandshakeStore } from '~/.server/auth/auth-handshake-store';
import { MemoryAuthHandshakeStore } from '~/.server/auth/auth-handshake-store-memory';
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

const defaultCookieConfig = new AuthCookieConfig({ NODE_ENV: 'production', SESSION_COOKIE_SECURE: true });
const defaultHandshakeConfig = new AuthHandshakeConfig({
  AUTH_HANDSHAKE_TTL_SECONDS: DEFAULT_AUTH_HANDSHAKE_TTL_SECONDS,
  AUTH_HANDSHAKE_MAX_COOKIES: DEFAULT_AUTH_HANDSHAKE_MAX_COOKIES,
});
const defaultCookieService = new DefaultAuthHandshakeCookieService(defaultCookieConfig, defaultHandshakeConfig);

function extractCookiePair(setCookieHeader: string): string {
  return setCookieHeader.split(';', 1)[0]!;
}

async function seedHandshake(store: AuthHandshakeStore, overrides: Partial<{ state: string; codeVerifier: string; maxAge?: number; nonce: string; returnUrl: string }> = {}) {
  const state = overrides.state ?? signinValues.state;
  const codeVerifier = overrides.codeVerifier ?? signinValues.codeVerifier;
  const nonce = overrides.nonce ?? signinValues.nonce;
  const returnUrl = overrides.returnUrl ?? '/en/protected';
  const { bindingToken } = await store.create({
    state,
    codeVerifier,
    ...(overrides.maxAge !== undefined && { maxAge: overrides.maxAge }),
    nonce,
    returnUrl,
  });
  const [setCookie] = await defaultCookieService.issueCookies({
    request: new Request('https://cdcp.example.test/auth/login'),
    state,
    bindingToken,
  });
  return {
    state,
    bindingToken,
    cookieHeader: extractCookiePair(setCookie!),
  };
}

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

function createArgs(provider: 'raoidc' | 'isams', path: string, search = '', options: { cookieHeader?: string; handshakeStore?: AuthHandshakeStore } = {}) {
  const serverConfig = { AUTH_PROVIDER: provider, AUTH_ISAMS_SESSION_MAX_LIFETIME_SECONDS: 43_200 } as unknown as ServerConfig;
  const auditService = mock<AuditService>();
  const authClient = mock<AuthClient>({ callbackPathname: provider === 'isams' ? '/auth/callback' : '/auth/callback/raoidc' });
  const authHandshakeStore = options.handshakeStore ?? new MemoryAuthHandshakeStore();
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
    [TYPES.AuthCookieConfig, defaultCookieConfig],
    [TYPES.AuthHandshakeConfig, defaultHandshakeConfig],
    [TYPES.AuthHandshakeCookieService, defaultCookieService],
    [TYPES.AuthHandshakeStore, authHandshakeStore],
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
  const headers = new Headers();

  if (options.cookieHeader) {
    headers.set('cookie', options.cookieHeader);
  }

  const args = { context, params: {}, request: new Request(url, { headers }), url, pattern: `/auth/${path}` };

  return { args, auditService, authClient, authHandshakeStore, authSessionIndex, accountMapperService, session };
}

async function runLoginLoader(args: ReturnType<typeof createArgs>['args']) {
  return await contextStorageMiddleware(args, async () => await loginLoader(args));
}

async function runCallbackLoader(args: ReturnType<typeof createArgs>['args']) {
  return await contextStorageMiddleware(args, async () => await callbackLoader(args));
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

  it('dispatches /auth/login to RAOIDC when AUTH_PROVIDER=raoidc and stores per-state handshake', async () => {
    const { args, authClient, authHandshakeStore, session } = createArgs('raoidc', 'login', '?returnto=/en/protected');
    authClient.generateSigninRequest.mockResolvedValue({ authUrl, ...signinValues });

    const response = (await runLoginLoader(args)) as Response;

    expect(authClient.generateSigninRequest).toHaveBeenCalledExactlyOnceWith('https://cdcp.example.test/auth/callback/raoidc');
    expect(response.headers.get('Location')).toBe(authUrl.href);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(session.set).not.toHaveBeenCalled();

    const [setCookie] = response.headers.getSetCookie();
    const bindingToken = await defaultCookieService.readBindingToken(new Request('https://cdcp.example.test/auth/callback/raoidc', { headers: { cookie: extractCookiePair(setCookie!) } }), signinValues.state);
    expect(await authHandshakeStore.consume(signinValues.state, Option.getOrThrow(bindingToken))).toEqual(
      Result.succeed({
        codeVerifier: signinValues.codeVerifier,
        nonce: signinValues.nonce,
        returnUrl: '/en/protected',
      }),
    );
  });

  describe('login (isams)', () => {
    it('uses the registered redirect URI, stores the sign-in values including maxAge in AuthHandshakeStore without rotating the session early, and redirects to the provider', async () => {
      const { args, authClient, authHandshakeStore, session } = createArgs('isams', 'login', '?returnto=/en/protected');
      authClient.generateSigninRequest.mockResolvedValue({ authUrl, ...signinValues, maxAge: 1200 });

      const response = (await runLoginLoader(args)) as Response;

      expect(authClient.generateSigninRequest).toHaveBeenCalledExactlyOnceWith(redirectUri);
      expect(response.headers.get('Location')).toBe(authUrl.href);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(session.regenerate).not.toHaveBeenCalled();
      expect(session.set).not.toHaveBeenCalled();

      const [setCookie] = response.headers.getSetCookie();
      const bindingToken = await defaultCookieService.readBindingToken(new Request(redirectUri, { headers: { cookie: extractCookiePair(setCookie!) } }), signinValues.state);
      expect(await authHandshakeStore.consume(signinValues.state, Option.getOrThrow(bindingToken))).toEqual(
        Result.succeed({
          codeVerifier: signinValues.codeVerifier,
          maxAge: 1200,
          nonce: signinValues.nonce,
          returnUrl: '/en/protected',
        }),
      );
    });

    it('consumes authOmitMaxAge once, saves the session, and forwards omitMaxAge: true to generateSigninRequest', async () => {
      const { args, authClient, session } = createArgs('isams', 'login', '?returnto=/en/protected');
      session.find.mockImplementation(((key: string) => (key === 'authOmitMaxAge' ? Option.some(true) : Option.none())) as Session['find']);
      session.has.mockImplementation(((key: string) => key === 'authOmitMaxAge') as Session['has']);
      authClient.generateSigninRequest.mockResolvedValue({ authUrl, ...signinValues });

      await runLoginLoader(args);

      expect(session.unset).toHaveBeenCalledWith('authOmitMaxAge');
      expect(session.save).toHaveBeenCalledOnce();
      expect(authClient.generateSigninRequest).toHaveBeenCalledExactlyOnceWith(redirectUri, { omitMaxAge: true });
    });

    it('rejects an unsafe returnto URL with 400 without calling the provider', async () => {
      const { args, authClient, session } = createArgs('isams', 'login', '?returnto=//evil.example.test');

      const response = (await runLoginLoader(args)) as Response;

      expect(response.status).toBe(400);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(authClient.generateSigninRequest).not.toHaveBeenCalled();
      expect(session.regenerate).not.toHaveBeenCalled();
      expect(session.set).not.toHaveBeenCalled();
    });
  });

  describe('callback (isams)', () => {
    it('returns 404 for /auth/callback/raoidc without consuming in-flight iSAMS handshakes', async () => {
      const handshakeStore = new MemoryAuthHandshakeStore();
      const seeded = await seedHandshake(handshakeStore);
      const { args, authClient } = createArgs('isams', 'callback/raoidc', `?code=synthetic-code&state=${seeded.state}`, {
        handshakeStore,
        cookieHeader: seeded.cookieHeader,
      });

      const response = (await runCallbackLoader(args)) as Response;

      expect(response.status).toBe(404);
      expect(authClient.handleCallback).not.toHaveBeenCalled();
      expect(Result.isSuccess(await handshakeStore.consume(seeded.state, seeded.bindingToken))).toBe(true);
    });

    it('queries AccountMapper, persists iSAMS session data, audits login, and redirects to returnUrl', async () => {
      const handshakeStore = new MemoryAuthHandshakeStore();
      const seeded = await seedHandshake(handshakeStore, { maxAge: 1200, returnUrl: '/en/protected' });
      const { args, auditService, authClient, accountMapperService, session } = createArgs('isams', 'callback', `?code=synthetic-code&state=${seeded.state}`, {
        handshakeStore,
        cookieHeader: seeded.cookieHeader,
      });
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
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(response.headers.getSetCookie()).toEqual([await defaultCookieService.clearCookie(seeded.state)]);
      expect(await handshakeStore.consume(seeded.state, seeded.bindingToken)).toEqual(Result.fail(new AuthHandshakeNotFoundError()));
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
      const handshakeStore = new MemoryAuthHandshakeStore();
      const seeded = await seedHandshake(handshakeStore);
      const { args, auditService, authClient, accountMapperService } = createArgs('isams', 'callback', `?code=synthetic-code&state=${seeded.state}`, {
        handshakeStore,
        cookieHeader: seeded.cookieHeader,
      });
      authClient.handleCallback.mockResolvedValue({ ...isamsCallbackResult, ssoCorrelationId: undefined });

      await runCallbackLoader(args);

      expect(accountMapperService.getUserInfo).toHaveBeenCalledExactlyOnceWith({ accessToken: Redacted.make('synthetic-access-token') });
      expect(auditService.createAudit).toHaveBeenCalledExactlyOnceWith(AUDIT_EVENT_AUTH_SESSION_CREATED, { userId: 'synthetic-sub' });
    });

    it('preserves originalId when the same iSAMS user re-authenticates and clears it for a different user', async () => {
      const sameStore = new MemoryAuthHandshakeStore();
      const sameSeeded = await seedHandshake(sameStore);
      const sameUser = createArgs('isams', 'callback', `?code=synthetic-code&state=${sameSeeded.state}`, {
        handshakeStore: sameStore,
        cookieHeader: sameSeeded.cookieHeader,
      });
      vi.mocked(sameUser.session.find).mockImplementation(((key: string) => (key === 'idToken' ? Option.some({ sid: 'old-sid', sub: 'synthetic-sub' }) : Option.none())) as Session['find']);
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

      const diffStore = new MemoryAuthHandshakeStore();
      const diffSeeded = await seedHandshake(diffStore);
      const differentUser = createArgs('isams', 'callback', `?code=synthetic-code&state=${diffSeeded.state}`, {
        handshakeStore: diffStore,
        cookieHeader: diffSeeded.cookieHeader,
      });
      vi.mocked(differentUser.session.find).mockImplementation(((key: string) => (key === 'idToken' ? Option.some({ sid: 'old-sid', sub: 'other-sub' }) : Option.none())) as Session['find']);
      differentUser.authClient.handleCallback.mockResolvedValue(isamsCallbackResult);

      await runCallbackLoader(differentUser.args);

      expect(differentUser.session.regenerate).toHaveBeenCalledExactlyOnceWith({ preserveOriginalId: false });
    });

    it('preserves normalized userInfoToken without birthdate when provider omits unverified birthdate', async () => {
      const handshakeStore = new MemoryAuthHandshakeStore();
      const seeded = await seedHandshake(handshakeStore);
      const { args, authClient, session } = createArgs('isams', 'callback', `?code=synthetic-code&state=${seeded.state}`, {
        handshakeStore,
        cookieHeader: seeded.cookieHeader,
      });
      authClient.handleCallback.mockResolvedValue({
        ...isamsCallbackResult,
        userInfoToken: { sub: 'synthetic-sub', locale: 'en-CA' },
      });

      await runCallbackLoader(args);

      expect(session.set).toHaveBeenCalledWith('userInfoToken', { sub: 'synthetic-sub', sin: '900000001', locale: 'en-CA' });
    });

    it('fails closed before creating a session when AccountMapper is bound, sin is absent, and accessToken is missing', async () => {
      const handshakeStore = new MemoryAuthHandshakeStore();
      const seeded = await seedHandshake(handshakeStore);
      const { args, accountMapperService, auditService, authClient, session } = createArgs('isams', 'callback', `?code=synthetic-code&state=${seeded.state}`, {
        handshakeStore,
        cookieHeader: seeded.cookieHeader,
      });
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
      const handshakeStore = new MemoryAuthHandshakeStore();
      const seeded = await seedHandshake(handshakeStore);
      const { args, authClient, session } = createArgs('isams', 'callback', `?code=synthetic-code&state=${seeded.state}`, {
        handshakeStore,
        cookieHeader: seeded.cookieHeader,
      });
      authClient.handleCallback.mockResolvedValue(isamsCallbackResult);
      const regenerateError = new Error('session store unavailable');
      vi.mocked(session.regenerate).mockRejectedValueOnce(regenerateError);

      await expect(runCallbackLoader(args)).rejects.toBe(regenerateError);
      expect(session.set).not.toHaveBeenCalled();
    });

    it('fails closed and destroys the saved session when back-channel logout index registration fails', async () => {
      const handshakeStore = new MemoryAuthHandshakeStore();
      const seeded = await seedHandshake(handshakeStore);
      const { args, authClient, authSessionIndex, session } = createArgs('isams', 'callback', `?code=synthetic-code&state=${seeded.state}`, {
        handshakeStore,
        cookieHeader: seeded.cookieHeader,
      });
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
      const silentStore = new MemoryAuthHandshakeStore();
      const silentSeeded = await seedHandshake(silentStore);
      const silentReauth = createArgs('isams', 'callback', `?code=synthetic-code&state=${silentSeeded.state}`, {
        handshakeStore: silentStore,
        cookieHeader: silentSeeded.cookieHeader,
      });
      vi.mocked(silentReauth.session.find).mockImplementation(((key: string) => {
        if (key === 'idToken') {
          return Option.some({ sid: 'old-sid', sub: 'synthetic-sub' });
        }

        if (key === 'authCeilingAt') {
          return Option.some(nowMs - 60_000);
        }

        return Option.none();
      }) as Session['find']);
      silentReauth.authClient.handleCallback.mockResolvedValue({
        ...isamsCallbackResult,
        authTime: nowMs - 15 * 60 * 1000,
        idTokenExpiresAt: nowMs + 10 * 60 * 1000,
      });

      await runCallbackLoader(silentReauth.args);
      expect(silentReauth.session.set).toHaveBeenCalledWith('authCeilingAt', nowMs + 10 * 60 * 1000);

      // Stale auth_time older than maxLifetime fails closed before saving or auditing.
      const staleStore = new MemoryAuthHandshakeStore();
      const staleSeeded = await seedHandshake(staleStore);
      const staleAuth = createArgs('isams', 'callback', `?code=synthetic-code&state=${staleSeeded.state}`, {
        handshakeStore: staleStore,
        cookieHeader: staleSeeded.cookieHeader,
      });
      staleAuth.authClient.handleCallback.mockResolvedValue({
        ...isamsCallbackResult,
        authTime: nowMs - 50_000 * 1000,
        idTokenExpiresAt: nowMs + 600 * 1000,
      });

      await expect(runCallbackLoader(staleAuth.args)).rejects.toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_TOKEN_RESPONSE_INVALID });
      expect(staleAuth.session.save).not.toHaveBeenCalled();
    });

    it('fails closed with HTTP 400 on forged iSAMS callback state without deleting the active handshake', async () => {
      const handshakeStore = new MemoryAuthHandshakeStore();
      const seeded = await seedHandshake(handshakeStore);
      const { args, authClient, session } = createArgs('isams', 'callback', '?code=synthetic-code&state=forged', {
        handshakeStore,
      });

      const thrown = await runCallbackLoader(args).catch((error: unknown) => error);

      expect(thrown).toMatchObject({
        type: 'DataWithResponseInit',
        data: { name: 'AppError', errorCode: ErrorCodes.AUTH_OIDC_CALLBACK_STATE_MISMATCH },
        init: { status: 400 },
      });
      expect(authClient.handleCallback).not.toHaveBeenCalled();
      expect(session.set).not.toHaveBeenCalled();
      // Active handshake remains intact for the legitimate browser.
      expect(Result.isSuccess(await handshakeStore.consume(seeded.state, seeded.bindingToken))).toBe(true);
    });

    it('consumes the handshake and propagates AccountMapper AppErrors without creating a session', async () => {
      const handshakeStore = new MemoryAuthHandshakeStore();
      const seeded = await seedHandshake(handshakeStore);
      const { args, authClient, accountMapperService, session } = createArgs('isams', 'callback', `?code=synthetic-code&state=${seeded.state}`, {
        handshakeStore,
        cookieHeader: seeded.cookieHeader,
      });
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
      expect(await handshakeStore.consume(seeded.state, seeded.bindingToken)).toEqual(Result.fail(new AuthHandshakeNotFoundError()));
      expect(session.set).not.toHaveBeenCalled();
    });

    it('fails closed with HTTP 400 when there is no binding cookie or stored handshake', async () => {
      const { args, authClient, session } = createArgs('isams', 'callback', '?code=synthetic-code&state=synthetic-state');

      const thrown = await runCallbackLoader(args).catch((error: unknown) => error);

      expect(thrown).toMatchObject({
        type: 'DataWithResponseInit',
        data: { name: 'AppError', errorCode: ErrorCodes.AUTH_OIDC_CALLBACK_STATE_MISMATCH },
        init: { status: 400 },
      });
      expect(authClient.handleCallback).not.toHaveBeenCalled();
      expect(session.set).not.toHaveBeenCalled();
    });

    it('redirects active iSAMS sessions (valid idTokenExpiresAt) to / on stale callback', async () => {
      vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T12:00:00Z') });
      const nowMs = Temporal.Now.instant().epochMilliseconds;
      const { args, authClient, session } = createArgs('isams', 'callback', '?code=stale&state=unknown');
      vi.mocked(session.find).mockImplementation(((key: string) => {
        if (key === 'idToken') {
          return Option.some({ sid: 'active-sid', sub: 'synthetic-sub' });
        }

        if (key === 'idTokenExpiresAt') {
          return Option.some(nowMs + 60_000);
        }

        return Option.none();
      }) as Session['find']);

      const response = (await runCallbackLoader(args)) as Response;

      expect(response.status).toBe(302);
      expect(response.headers.get('Location')).toBe('/');
      expect(authClient.handleCallback).not.toHaveBeenCalled();
    });

    it('consumes the handshake when a matched-state callback fails provider validation', async () => {
      const handshakeStore = new MemoryAuthHandshakeStore();
      const seeded = await seedHandshake(handshakeStore);
      const { args, authClient, session } = createArgs('isams', 'callback', `?state=${seeded.state}`, {
        handshakeStore,
        cookieHeader: seeded.cookieHeader,
      });
      authClient.handleCallback.mockRejectedValue(new AppError('OIDC callback is invalid.', ErrorCodes.AUTH_OIDC_CONNECTIVITY_CALLBACK_INVALID, { httpStatusCode: HttpStatusCodes.BAD_REQUEST }));

      await expect(runCallbackLoader(args)).rejects.toMatchObject({
        errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_CALLBACK_INVALID,
        httpStatusCode: HttpStatusCodes.BAD_REQUEST,
      });

      expect(await handshakeStore.consume(seeded.state, seeded.bindingToken)).toEqual(Result.fail(new AuthHandshakeNotFoundError()));
      expect(session.set).not.toHaveBeenCalled();
    });
  });
});
