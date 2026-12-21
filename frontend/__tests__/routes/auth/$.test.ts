// @vitest-environment node

import { RouterContextProvider, createRequestHandler } from 'react-router';
import type { RouteObject, ServerBuild } from 'react-router';

import { ATTR_OTEL_EVENT_NAME } from '@opentelemetry/semantic-conventions';
import { Option } from 'effect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { AppContainerProvider } from '~/.server/app-container-provider';
import { DefaultAuditService } from '~/.server/audit/audit-service';
import { AuthCookieConfig } from '~/.server/auth/auth-cookie-config';
import { AuthHandshakeConfig } from '~/.server/auth/auth-handshake-config';
import { DEFAULT_AUTH_HANDSHAKE_MAX_COOKIES, DEFAULT_AUTH_HANDSHAKE_TTL_SECONDS } from '~/.server/auth/auth-handshake-config-schema';
import { DefaultAuthHandshakeCookieService } from '~/.server/auth/auth-handshake-cookie-service';
import type { AuthHandshakeStore } from '~/.server/auth/auth-handshake-store';
import { MemoryAuthHandshakeStore } from '~/.server/auth/auth-handshake-store-memory';
import type { RaoidcService } from '~/.server/auth/raoidc-service';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { contextStorageMiddleware } from '~/.server/middlewares/context-storage';
import type { InstrumentationService } from '~/.server/observability/instrumentation-service';
import { withAppErrorResponses } from '~/.server/utils/app-error-boundary';
import type { IdToken, UserinfoToken } from '~/.server/utils/raoidc-utils';
import type { Session } from '~/.server/web/session';
import { AppError } from '~/errors/app-error';
import { ErrorCodes } from '~/errors/error-codes';
import { headers as rootHeaders } from '~/root';
import AuthRoute, { loader } from '~/routes/auth/$';

const NOW_ISO = '2026-07-01T12:00:00Z';
const NOW_EPOCH_SECONDS = Math.floor(Temporal.Instant.from(NOW_ISO).epochMilliseconds / 1000);
const ACTIVE_EXP = NOW_EPOCH_SECONDS + 900;
const EXPIRED_EXP = NOW_EPOCH_SECONDS - 60;

const ISSUER = 'https://provider.invalid';
const idToken = { sub: 'session-user', sid: 'session-id', iss: ISSUER, exp: ACTIVE_EXP } as IdToken;
const userInfoToken = { sub: 'session-user', sin: '999999998' } as UserinfoToken;

const defaultServerConfig = {
  AUTH_HANDSHAKE_MAX_COOKIES: DEFAULT_AUTH_HANDSHAKE_MAX_COOKIES,
  AUTH_HANDSHAKE_TTL_SECONDS: DEFAULT_AUTH_HANDSHAKE_TTL_SECONDS,
  AUTH_RASCL_LOGOUT_URL: 'https://rascl.invalid/logout',
  NODE_ENV: 'production',
  SESSION_COOKIE_SECURE: true,
  SESSION_COOKIE_DOMAIN: undefined,
} as ServerConfig;

const defaultCookieConfig = new AuthCookieConfig(defaultServerConfig);
const defaultHandshakeConfig = new AuthHandshakeConfig(defaultServerConfig);
const defaultCookieService = new DefaultAuthHandshakeCookieService(defaultCookieConfig, defaultHandshakeConfig);

function createSessionMock(initial: Partial<Record<'idToken' | 'originalId' | 'userInfoToken', unknown>> = {}, id = 'session-1') {
  const data = new Map<string, unknown>(Object.entries(initial));
  const session = mock<Session>({ id });
  session.has.mockImplementation((key) => data.has(key));
  session.find.mockImplementation(((key: string) => (data.has(key) ? Option.some(data.get(key)) : Option.none())) as Session['find']);
  session.get.mockImplementation(((key: string) => data.get(key)) as Session['get']);
  session.set.mockImplementation(((key: string, value: unknown) => {
    data.set(key, value);
  }) as Session['set']);
  session.save.mockResolvedValue();
  session.destroy.mockResolvedValue();
  session.regenerate.mockImplementation(async (options) => {
    const previousStorageId = (data.get('originalId') as string | undefined) ?? session.id;
    data.clear();

    if (options?.preserveOriginalId) {
      data.set('originalId', previousStorageId);
    }

    await Promise.resolve();
  });
  return session;
}

type CreateArgsOptions = {
  cookieHeader?: string;
  handshakeStore?: AuthHandshakeStore;
  search?: string;
  serverConfig?: Partial<ServerConfig>;
};

function createArgs(slug: string, session: Session, options: CreateArgsOptions = {}) {
  const url = `https://localhost/auth/${slug}${options.search ?? ''}`;
  const authHandshakeStore = options.handshakeStore ?? new MemoryAuthHandshakeStore();
  const logger = mock<Logger>();
  vi.mocked(createLogger).mockReturnValue(logger);
  const auditService = new DefaultAuditService();
  const counters = new Map<string, ReturnType<typeof vi.fn>>();
  const instrumentationService = mock<InstrumentationService>();
  instrumentationService.createCounter.mockImplementation(((name: string) => {
    let add = counters.get(name);

    if (!add) {
      add = vi.fn();
      counters.set(name, add);
    }

    return { add };
  }) as unknown as InstrumentationService['createCounter']);
  const raoidcService = mock<RaoidcService>();
  raoidcService.generateSignoutRequest.mockReturnValue('https://provider.invalid/logout');
  raoidcService.handleCallback.mockResolvedValue({ accessToken: 'access-token-canary', idToken, userInfoToken });

  const resolvedServerConfig = { ...defaultServerConfig, ...options.serverConfig } as ServerConfig;
  const resolvedCookieConfig = new AuthCookieConfig(resolvedServerConfig);
  const resolvedHandshakeConfig = new AuthHandshakeConfig(resolvedServerConfig);
  const services = new Map<unknown, unknown>([
    [TYPES.AuditService, auditService],
    [TYPES.AuthCookieConfig, resolvedCookieConfig],
    [TYPES.AuthHandshakeConfig, resolvedHandshakeConfig],
    [TYPES.AuthHandshakeCookieService, new DefaultAuthHandshakeCookieService(resolvedCookieConfig, resolvedHandshakeConfig)],
    [TYPES.AuthHandshakeStore, authHandshakeStore],
    [TYPES.InstrumentationService, instrumentationService],
    [TYPES.RaoidcService, raoidcService],
    [TYPES.ServerConfig, resolvedServerConfig],
  ]);
  const appContainer = mock<AppContainerProvider>();
  appContainer.get.mockImplementation(((serviceIdentifier: unknown) => services.get(serviceIdentifier)) as unknown as AppContainerProvider['get']);

  const context = new RouterContextProvider();
  context.set(appContext, { appContainer, session });

  const headers = new Headers();

  if (options.cookieHeader) {
    headers.set('cookie', options.cookieHeader);
  }

  return {
    args: { context, params: { '*': slug }, request: new Request(url, { headers }), url: new URL(url), pattern: '/auth/*' },
    authHandshakeStore,
    counters,
    logger,
    raoidcService,
  };
}

async function runLoader(args: ReturnType<typeof createArgs>['args']) {
  return await contextStorageMiddleware(args, async () => await loader(args));
}

function extractCookiePair(setCookieHeader: string): string {
  return setCookieHeader.split(';', 1)[0]!;
}

async function buildBindingCookiePair(state: string, token: string): Promise<string> {
  const [setCookie] = await defaultCookieService.issueCookies({
    request: new Request('https://localhost/auth/login/raoidc'),
    state,
    bindingToken: token,
  });
  return extractCookiePair(setCookie!);
}

async function seedHandshake(store: AuthHandshakeStore, overrides: Partial<{ state: string; codeVerifier: string; nonce: string; returnUrl: string }> = {}) {
  const state = overrides.state ?? 'state-1';
  const codeVerifier = overrides.codeVerifier ?? 'verifier-1';
  const nonce = overrides.nonce ?? 'nonce-1';
  const returnUrl = overrides.returnUrl ?? '/en/protected/home?lang=en';
  const { bindingToken } = await store.create({ state, codeVerifier, nonce, returnUrl });
  const cookieHeader = await buildBindingCookiePair(state, bindingToken);
  const bindingCookieName = cookieHeader.split('=', 1)[0]!;
  return {
    state,
    codeVerifier,
    nonce,
    returnUrl,
    bindingCookieName,
    bindingToken,
    cookieHeader,
  };
}

function expectSessionAudit(logger: Logger, eventId: string) {
  expect(logger.audit).toHaveBeenCalledExactlyOnceWith('Audit event recorded', {
    [ATTR_OTEL_EVENT_NAME]: 'cdcp.audit.recorded',
    'cdcp.audit.event_id': eventId,
    'cdcp.user.id': idToken.sub,
  });
}

function createAuthRequestHandler() {
  const routes: RouteObject[] = [
    {
      id: 'root',
      path: '/',
      children: [{ id: 'auth/$', path: 'auth/*' }],
    },
  ];
  const build: ServerBuild = {
    entry: {
      module: {
        async default(_request, status, headers, entry) {
          return await Promise.resolve(new Response(JSON.stringify({ errors: entry.staticHandlerContext.errors }), { status, headers }));
        },
      },
    },
    routes: {
      root: {
        id: 'root',
        path: '/',
        module: {
          default: () => null,
          ErrorBoundary: () => null,
          headers: rootHeaders,
        },
      },
      'auth/$': {
        id: 'auth/$',
        parentId: 'root',
        path: 'auth/*',
        module: {
          default: AuthRoute,
          loader: async (loaderArgs) => await contextStorageMiddleware(loaderArgs, async () => await loader(loaderArgs as Parameters<typeof loader>[0])),
        },
      },
    },
    assets: { entry: { imports: [], module: '' }, routes: {}, url: '', version: '' },
    publicPath: '/',
    assetsBuildDirectory: 'build/client',
    future: {},
    ssr: true,
    isSpaMode: false,
    prerender: [],
    routeDiscovery: { mode: 'initial', manifestPath: '/__manifest' },
  };

  return createRequestHandler(withAppErrorResponses(build, routes), 'production');
}

describe('auth route', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: Temporal.Instant.from(NOW_ISO) });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.mocked(createLogger).mockImplementation(() => mock<Logger>());
  });

  describe('audit attribution', () => {
    it('attributes the session-created audit to the authenticated user', async () => {
      const session = createSessionMock();
      const handshakeStore = new MemoryAuthHandshakeStore();
      const seeded = await seedHandshake(handshakeStore, { returnUrl: '/en/protected/home' });
      const { args, logger, raoidcService } = createArgs('callback/raoidc', session, {
        handshakeStore,
        search: `?code=auth-code&state=${seeded.state}`,
        cookieHeader: seeded.cookieHeader,
      });

      const response = (await runLoader(args)) as Response;

      expect(response.status).toBe(302);
      expect(response.headers.get('Location')).toBe('/en/protected/home');
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(raoidcService.handleCallback).toHaveBeenCalledWith(expect.objectContaining({ expectedNonce: seeded.nonce, expectedState: seeded.state, codeVerifier: seeded.codeVerifier }));
      expect(session.regenerate).toHaveBeenCalledExactlyOnceWith({ preserveOriginalId: false });
      expect(session.regenerate.mock.invocationCallOrder[0]).toBeLessThan(session.set.mock.invocationCallOrder[0]!);
      expect(session.save).toHaveBeenCalledOnce();
      expectSessionAudit(logger, 'auth.session-created');
      expect(session.set).toHaveBeenCalledWith('idToken', idToken);
      expect(session.set).toHaveBeenCalledWith('userInfoToken', userInfoToken);
    });

    it.each([
      ['missing SIN', { sub: 'session-user' } as UserinfoToken],
      ['mismatched subjects', { sub: 'other-user', sin: '999999998' } as UserinfoToken],
    ])('attributes login to the ID token subject when user information has %s', async (_label, incompleteUserInfo) => {
      const session = createSessionMock();
      const handshakeStore = new MemoryAuthHandshakeStore();
      const seeded = await seedHandshake(handshakeStore);
      const { args, logger, raoidcService } = createArgs('callback/raoidc', session, {
        handshakeStore,
        search: `?code=auth-code&state=${seeded.state}`,
        cookieHeader: seeded.cookieHeader,
      });
      raoidcService.handleCallback.mockResolvedValue({ accessToken: 'access-token-canary', idToken, userInfoToken: incompleteUserInfo });

      await runLoader(args);

      expectSessionAudit(logger, 'auth.session-created');
      expect(session.set).toHaveBeenCalledWith('userInfoToken', incompleteUserInfo);
    });

    it('attributes the session-destroyed audit to the session user', async () => {
      const session = createSessionMock({ idToken, userInfoToken });
      const { args, logger } = createArgs('logout', session);

      const response = (await runLoader(args)) as Response;

      expect(response.status).toBe(302);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expectSessionAudit(logger, 'auth.session-destroyed');
      expect(session.destroy).toHaveBeenCalledOnce();
    });

    it.each([
      ['missing user information', undefined],
      ['missing SIN', { sub: 'session-user' } as UserinfoToken],
      ['mismatched subjects', { sub: 'other-user', sin: '999999998' } as UserinfoToken],
    ])('attributes logout to the ID token subject with %s', async (_label, incompleteUserInfo) => {
      const session = createSessionMock({ idToken, ...(incompleteUserInfo ? { userInfoToken: incompleteUserInfo } : {}) });
      const { args, logger } = createArgs('logout', session);

      await runLoader(args);

      expectSessionAudit(logger, 'auth.session-destroyed');
      expect(session.destroy).toHaveBeenCalledOnce();
    });

    it('audits logout as anonymous when the ID token has no subject', async () => {
      const session = createSessionMock({ idToken: { sid: 'session-id' } as IdToken });
      const { args, logger } = createArgs('logout', session);

      await runLoader(args);

      expect(logger.audit).toHaveBeenCalledExactlyOnceWith('Audit event recorded', {
        [ATTR_OTEL_EVENT_NAME]: 'cdcp.audit.recorded',
        'cdcp.audit.event_id': 'auth.session-destroyed',
        'cdcp.user.id': 'anonymous',
      });
      expect(session.destroy).toHaveBeenCalledOnce();
    });

    it('does not create a logout audit without an ID token and sets Cache-Control: no-store', async () => {
      const session = createSessionMock();
      const { args, logger } = createArgs('logout', session);

      const response = (await runLoader(args).catch((error: unknown) => error)) as Response;

      expect(response).toBeInstanceOf(Response);
      expect(response.status).toBe(302);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(logger.audit).not.toHaveBeenCalled();
      expect(session.destroy).not.toHaveBeenCalled();
    });
  });

  describe('concurrent multi-tab login and session rotation', () => {
    it('supports two concurrent tabs logging in with __Host- cookies and rotates Tab 2 while preserving originalId storage', async () => {
      const handshakeStore = new MemoryAuthHandshakeStore();
      const session = createSessionMock({}, 'sid-X');

      // Tab 1 initiates login
      const login1 = createArgs('login/raoidc', session, {
        handshakeStore,
        search: '?returnto=%2Fen%2Fprotected%2Fhome',
      });
      login1.raoidcService.generateSigninRequest.mockResolvedValue({
        authUrl: new URL('https://provider.invalid/authorize?state=state-tab-1'),
        codeVerifier: 'verifier-tab-1',
        nonce: 'nonce-tab-1',
        state: 'state-tab-1',
      });
      const loginRes1 = (await runLoader(login1.args)) as Response;
      expect(loginRes1.status).toBe(302);
      expect(loginRes1.headers.get('Cache-Control')).toBe('no-store');
      expect(loginRes1.headers.getSetCookie()[0]).toContain('__Host-cdcp_auth_tx_');
      expect(loginRes1.headers.getSetCookie()[0]).toContain('Path=/;');
      const tab1CookiePair = extractCookiePair(loginRes1.headers.getSetCookie()[0]!);

      // Tab 2 initiates login concurrently before Tab 1 finishes callback
      const login2 = createArgs('login/raoidc', session, {
        handshakeStore,
        search: '?returnto=%2Fen%2Fprotected%2Fletters',
        cookieHeader: tab1CookiePair,
      });
      login2.raoidcService.generateSigninRequest.mockResolvedValue({
        authUrl: new URL('https://provider.invalid/authorize?state=state-tab-2'),
        codeVerifier: 'verifier-tab-2',
        nonce: 'nonce-tab-2',
        state: 'state-tab-2',
      });
      const loginRes2 = (await runLoader(login2.args)) as Response;
      expect(loginRes2.status).toBe(302);
      expect(loginRes2.headers.get('Cache-Control')).toBe('no-store');
      const tab2CookiePair = extractCookiePair(loginRes2.headers.getSetCookie()[0]!);

      // Neither login mutated req.session
      expect(session.set).not.toHaveBeenCalled();
      expect(tab1CookiePair).not.toBe(tab2CookiePair);

      const browserCookies = `${tab1CookiePair}; ${tab2CookiePair}`;

      // Tab 1 completes callback first: unauthenticated X -> Y (rotates session)
      const callback1 = createArgs('callback/raoidc', session, {
        handshakeStore,
        search: '?code=code-1&state=state-tab-1',
        cookieHeader: browserCookies,
      });
      const cbRes1 = (await runLoader(callback1.args)) as Response;
      expect(cbRes1.status).toBe(302);
      expect(cbRes1.headers.get('Location')).toBe('/en/protected/home');
      expect(cbRes1.headers.get('Cache-Control')).toBe('no-store');
      expect(session.regenerate).toHaveBeenCalledExactlyOnceWith({ preserveOriginalId: false });
      expect(session.save).toHaveBeenCalledTimes(1);

      // Simulate rotated session ID Y now active in browser for Tab 2's callback
      session.id = 'sid-Y';
      session.regenerate.mockClear();

      // Tab 2 completes callback second: rotates Y -> Z with preserveOriginalId: true, preserving Tab 1's storage and Tab 2's returnUrl
      const refreshedIdToken = { ...idToken, sid: 'session-id-2', exp: ACTIVE_EXP + 60 } as IdToken;
      const callback2 = createArgs('callback/raoidc', session, {
        handshakeStore,
        search: '?code=code-2&state=state-tab-2',
        cookieHeader: tab2CookiePair,
      });
      callback2.raoidcService.handleCallback.mockResolvedValue({
        accessToken: 'access-token-2',
        idToken: refreshedIdToken,
        userInfoToken,
      });

      const cbRes2 = (await runLoader(callback2.args)) as Response;
      expect(cbRes2.status).toBe(302);
      expect(cbRes2.headers.get('Location')).toBe('/en/protected/letters');
      expect(cbRes2.headers.get('Cache-Control')).toBe('no-store');
      expect(session.regenerate).toHaveBeenCalledExactlyOnceWith({ preserveOriginalId: true });
      expect(Option.getOrUndefined(session.find('originalId'))).toBe('sid-Y');
      expect(session.set).toHaveBeenCalledWith('idToken', refreshedIdToken);
      expect(session.save).toHaveBeenCalledTimes(2);
      expect(cbRes2.headers.getSetCookie()).toEqual([await defaultCookieService.clearCookie('state-tab-2')]);
    });

    it('rotates with preserveOriginalId: true when re-authenticating the same (iss, sub) with an expired ID token', async () => {
      const expiredPrevious = { sub: 'session-user', sid: 'old-sid', iss: ISSUER, exp: EXPIRED_EXP } as IdToken;
      const session = createSessionMock({ idToken: expiredPrevious }, 'original-sid');
      const handshakeStore = new MemoryAuthHandshakeStore();
      const seeded = await seedHandshake(handshakeStore);
      const { args } = createArgs('callback/raoidc', session, {
        handshakeStore,
        search: `?code=auth-code&state=${seeded.state}`,
        cookieHeader: seeded.cookieHeader,
      });

      await runLoader(args);

      expect(session.regenerate).toHaveBeenCalledExactlyOnceWith({ preserveOriginalId: true });
      expect(session.set).toHaveBeenCalledWith('idToken', idToken);
      expect(session.save).toHaveBeenCalledOnce();
    });

    it.each([
      ['different sub', { sub: 'different-user', sid: 'old-sid', iss: ISSUER, exp: ACTIVE_EXP } as IdToken],
      ['different iss', { sub: 'session-user', sid: 'old-sid', iss: 'https://other-issuer.invalid', exp: ACTIVE_EXP } as IdToken],
    ])('rotates with preserveOriginalId: false on account switch (%s)', async (_label, previousIdToken) => {
      const session = createSessionMock({ idToken: previousIdToken }, 'original-sid');
      const handshakeStore = new MemoryAuthHandshakeStore();
      const seeded = await seedHandshake(handshakeStore);
      const { args } = createArgs('callback/raoidc', session, {
        handshakeStore,
        search: `?code=auth-code&state=${seeded.state}`,
        cookieHeader: seeded.cookieHeader,
      });

      await runLoader(args);

      expect(session.regenerate).toHaveBeenCalledExactlyOnceWith({ preserveOriginalId: false });
      expect(session.save).toHaveBeenCalledOnce();
    });
  });

  describe('CSRF protection, replay defense, fast path, and fail-closed callback rejection', () => {
    it('fails closed with HTTP 400 on missing or wrong binding cookie without deleting the victim handshake', async () => {
      const handshakeStore = new MemoryAuthHandshakeStore();
      const seeded = await seedHandshake(handshakeStore, { state: 'victim-state', returnUrl: '/en/protected/profile' });

      // Attacker / blocked-cookies attempt 1: missing cookie -> immediate 400 (no redirect loop) and no no-op Set-Cookie
      const attackerSession1 = createSessionMock({}, 'attacker-1');
      const missingCookieReq = createArgs('callback/raoidc', attackerSession1, {
        handshakeStore,
        search: `?code=attacker-code&state=${seeded.state}`,
      });
      const missingThrown = await runLoader(missingCookieReq.args).catch((error: unknown) => error);
      expect(missingThrown).toMatchObject({
        type: 'DataWithResponseInit',
        data: { name: 'AppError', errorCode: ErrorCodes.AUTH_OIDC_CALLBACK_STATE_MISMATCH },
        init: { status: 400 },
      });
      expect((missingThrown as { init: { headers: Headers } }).init.headers.getSetCookie()).toEqual([]);
      expect(missingCookieReq.raoidcService.handleCallback).not.toHaveBeenCalled();

      // Attacker attempt 2: wrong binding cookie -> immediate 400 and clears bad cookie without deleting victim tx
      const attackerSession2 = createSessionMock({}, 'attacker-2');
      const wrongCookieReq = createArgs('callback/raoidc', attackerSession2, {
        handshakeStore,
        search: `?code=attacker-code&state=${seeded.state}`,
        cookieHeader: await buildBindingCookiePair(seeded.state, 'wrong-token'),
      });
      const wrongThrown = await runLoader(wrongCookieReq.args).catch((error: unknown) => error);
      expect(wrongThrown).toMatchObject({
        type: 'DataWithResponseInit',
        data: { name: 'AppError', errorCode: ErrorCodes.AUTH_OIDC_CALLBACK_STATE_MISMATCH },
        init: { status: 400 },
      });
      expect((wrongThrown as { init: { headers: Headers } }).init.headers.getSetCookie()).toEqual([await defaultCookieService.clearCookie(seeded.state)]);
      expect(wrongCookieReq.raoidcService.handleCallback).not.toHaveBeenCalled();

      // Legitimate victim callback still succeeds with the intact handshake
      const victimSession = createSessionMock({}, 'victim-sid');
      const victimReq = createArgs('callback/raoidc', victimSession, {
        handshakeStore,
        search: `?code=victim-code&state=${seeded.state}`,
        cookieHeader: seeded.cookieHeader,
      });
      const victimRes = (await runLoader(victimReq.args)) as Response;
      expect(victimRes.status).toBe(302);
      expect(victimRes.headers.get('Location')).toBe('/en/protected/profile');
      expect(victimReq.raoidcService.handleCallback).toHaveBeenCalledOnce();
    });

    it('fails closed with HTTP 400 on replayed callback state without exchanging code', async () => {
      const handshakeStore = new MemoryAuthHandshakeStore();
      const seeded = await seedHandshake(handshakeStore, { state: 'replay-state' });

      const firstSession = createSessionMock();
      const first = createArgs('callback/raoidc', firstSession, {
        handshakeStore,
        search: `?code=code-1&state=${seeded.state}`,
        cookieHeader: seeded.cookieHeader,
      });
      await runLoader(first.args);

      // Replay from an unauthenticated session fails closed with 400 without calling handleCallback
      const replaySession = createSessionMock();
      const replay = createArgs('callback/raoidc', replaySession, {
        handshakeStore,
        search: `?code=code-1&state=${seeded.state}`,
        cookieHeader: seeded.cookieHeader,
      });
      const replayThrown = await runLoader(replay.args).catch((error: unknown) => error);

      expect(replayThrown).toMatchObject({
        type: 'DataWithResponseInit',
        data: { name: 'AppError', errorCode: ErrorCodes.AUTH_OIDC_CALLBACK_STATE_MISMATCH },
        init: { status: 400 },
      });
      expect(replay.raoidcService.handleCallback).not.toHaveBeenCalled();
      expect(replaySession.regenerate).not.toHaveBeenCalled();
      expect(replay.logger.audit).not.toHaveBeenCalled();
    });

    it('redirects already-authenticated stale callbacks directly to / without exchanging code or mutating session', async () => {
      const session = createSessionMock({ idToken }, 'active-sid');
      const { args, counters, logger, raoidcService } = createArgs('callback/raoidc', session, {
        search: '?code=stale-code&state=unknown-state&returnto=%2Fevil',
        cookieHeader: await buildBindingCookiePair('unknown-state', 'stale-tok'),
      });

      const response = (await runLoader(args)) as Response;

      expect(response).toBeInstanceOf(Response);
      expect(response.status).toBe(302);
      expect(response.headers.get('Location')).toBe('/');
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(response.headers.getSetCookie()).toEqual([await defaultCookieService.clearCookie('unknown-state')]);
      expect(raoidcService.handleCallback).not.toHaveBeenCalled();
      expect(session.save).not.toHaveBeenCalled();
      expect(logger.warn).not.toHaveBeenCalled();
      expect(counters.get('auth.callback.raoidc.requests.state-mismatch')).toBeUndefined();
      expect(logger.debug).toHaveBeenCalledWith(
        'Stale authentication callback received for active session; redirecting to default return URL',
        expect.objectContaining({
          'error.type': 'authentication_callback_state_mismatch',
          'cdcp.auth.handshake.failure_reason': 'handshake_not_found',
        }),
      );
    });

    it('fails closed with HTTP 400 when a stale callback arrives for a session with an expired ID token', async () => {
      const expiredIdToken = { sub: 'session-user', sid: 'old-sid', iss: ISSUER, exp: EXPIRED_EXP } as IdToken;
      const session = createSessionMock({ idToken: expiredIdToken }, 'expired-sid');
      const { args, counters, logger, raoidcService } = createArgs('callback/raoidc', session, {
        search: '?code=stale-code&state=unknown-state',
        cookieHeader: await buildBindingCookiePair('unknown-state', 'stale-tok'),
      });

      const thrown = await runLoader(args).catch((error: unknown) => error);

      expect(thrown).toMatchObject({
        type: 'DataWithResponseInit',
        data: { name: 'AppError', errorCode: ErrorCodes.AUTH_OIDC_CALLBACK_STATE_MISMATCH },
        init: { status: 400 },
      });
      expect((thrown as { init: { headers: Headers } }).init.headers.getSetCookie()).toEqual([await defaultCookieService.clearCookie('unknown-state')]);
      expect(raoidcService.handleCallback).not.toHaveBeenCalled();
      expect(counters.get('auth.callback.raoidc.requests.state-mismatch')).toHaveBeenCalledOnce();
      expect(logger.warn).toHaveBeenCalledExactlyOnceWith('Authentication callback state does not match; rejecting callback', expect.objectContaining({ 'cdcp.auth.handshake.failure_reason': 'handshake_not_found' }));
    });

    it.each([
      ['duplicate state', '?code=c&state=a&state=b'],
      ['oversized state', `?code=c&state=${'a'.repeat(129)}`],
      ['invalid characters in state', '?code=c&state=bad%20state!'],
    ])('rejects %s with HTTP 400 before consuming handshakes', async (_label, search) => {
      const session = createSessionMock();
      const { args, logger, raoidcService } = createArgs('callback/raoidc', session, { search });

      const thrown = await runLoader(args).catch((error: unknown) => error);

      expect(thrown).toMatchObject({
        type: 'DataWithResponseInit',
        data: { name: 'AppError', errorCode: ErrorCodes.AUTH_OIDC_CALLBACK_STATE_MISMATCH },
        init: { status: 400 },
      });
      expect(raoidcService.handleCallback).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith('Authentication callback state does not match; rejecting callback', expect.objectContaining({ 'cdcp.auth.handshake.failure_reason': 'missing_or_duplicate_state' }));
    });

    it('rethrows provider errors after a valid handshake is consumed', async () => {
      const session = createSessionMock();
      const handshakeStore = new MemoryAuthHandshakeStore();
      const seeded = await seedHandshake(handshakeStore);
      const { args, raoidcService } = createArgs('callback/raoidc', session, {
        handshakeStore,
        search: `?error=access_denied&state=${seeded.state}`,
        cookieHeader: seeded.cookieHeader,
      });
      const providerError = new AppError('Provider error parameter in callback.', ErrorCodes.AUTH_OIDC_CALLBACK_PROVIDER_ERROR);
      raoidcService.handleCallback.mockRejectedValue(providerError);

      await expect(runLoader(args)).rejects.toBe(providerError);
    });
  });

  describe('cookie pruning, Cache-Control headers, and ErrorBoundary integration', () => {
    it('prunes oldest excess __Host-cdcp_auth_tx_* cookies when 5 or more exist on login', async () => {
      const session = createSessionMock();
      const staleCookies = ['__Host-cdcp_auth_tx_0000000000000001=a', '__Host-cdcp_auth_tx_0000000000000002=b', '__Host-cdcp_auth_tx_0000000000000003=c', '__Host-cdcp_auth_tx_0000000000000004=d', '__Host-cdcp_auth_tx_0000000000000005=e'].join('; ');
      const { args, raoidcService } = createArgs('login/raoidc', session, {
        cookieHeader: staleCookies,
      });
      raoidcService.generateSigninRequest.mockResolvedValue({
        authUrl: new URL('https://provider.invalid/authorize'),
        codeVerifier: 'v-new',
        nonce: 'n-new',
        state: 'state-new',
      });

      const response = (await runLoader(args)) as Response;
      const setCookies = response.headers.getSetCookie();

      expect(response.status).toBe(302);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(setCookies).toHaveLength(2);
      expect(setCookies[0]).toContain('__Host-cdcp_auth_tx_0000000000000001=; Max-Age=0; Path=/');
      expect(setCookies[1]).toMatch(/^__Host-cdcp_auth_tx_[0-9a-f]{16}=/);
    });

    it('routes callback 400, invalid returnto 400, and unknown /auth/* 404 through React Router ErrorBoundary with no-store headers', async () => {
      const handler = createAuthRequestHandler();
      const session = createSessionMock({}, 'anon-sid');

      // 1. Callback handshake failure -> 400 ErrorBoundary + Set-Cookie clear
      const callbackArgs = createArgs('callback/raoidc', session, {
        search: '?code=bad&state=loop-state',
        cookieHeader: await buildBindingCookiePair('loop-state', 'stale'),
      }).args;
      const callbackResponse = await handler(callbackArgs.request, callbackArgs.context);
      const callbackBody = JSON.parse(await callbackResponse.text()) as { errors: Record<string, { status: number; data: { errorCode: string; name: string } }> };

      expect(callbackResponse.status).toBe(400);
      expect(callbackResponse.headers.get('Cache-Control')).toContain('no-store');
      expect(callbackResponse.headers.getSetCookie()).toEqual([await defaultCookieService.clearCookie('loop-state')]);
      expect(callbackBody.errors.root).toMatchObject({
        status: 400,
        data: { name: 'AppError', errorCode: ErrorCodes.AUTH_OIDC_CALLBACK_STATE_MISMATCH },
      });

      // 2. Invalid returnto -> 400 ErrorBoundary (not blank document)
      const invalidReturnArgs = createArgs('login/raoidc', session, { search: '?returnto=https://evil.invalid' }).args;
      const invalidReturnResponse = await handler(invalidReturnArgs.request, invalidReturnArgs.context);
      const invalidReturnBody = JSON.parse(await invalidReturnResponse.text()) as { errors: Record<string, { status: number }> };

      expect(invalidReturnResponse.status).toBe(400);
      expect(invalidReturnResponse.headers.get('Cache-Control')).toContain('no-store');
      expect(invalidReturnBody.errors.root).toMatchObject({ status: 400 });

      // 3. Unknown /auth/* slug -> 404 ErrorBoundary (not blank document)
      const unknownArgs = createArgs('unknown', session).args;
      const unknownResponse = await handler(unknownArgs.request, unknownArgs.context);
      const unknownBody = JSON.parse(await unknownResponse.text()) as { errors: Record<string, { status: number }> };

      expect(unknownResponse.status).toBe(404);
      expect(unknownResponse.headers.get('Cache-Control')).toContain('no-store');
      expect(unknownBody.errors.root).toMatchObject({ status: 404 });
    });
  });
});
