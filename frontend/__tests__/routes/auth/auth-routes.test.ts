// @vitest-environment node

import { RouterContextProvider } from 'react-router';

import { ATTR_OTEL_EVENT_NAME } from '@opentelemetry/semantic-conventions';
import { Option } from 'effect';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { AppContainerProvider } from '~/.server/app-container-provider';
import { DefaultAuditService } from '~/.server/audit/audit-service';
import type { AuthClient } from '~/.server/auth/auth-client';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { contextStorageMiddleware } from '~/.server/middlewares/context-storage';
import type { InstrumentationService } from '~/.server/observability/instrumentation-service';
import type { IdToken, UserinfoToken } from '~/.server/utils/raoidc-utils';
import type { Session } from '~/.server/web/session';
import { AppError } from '~/errors/app-error';
import { ErrorCodes } from '~/errors/error-codes';
import { loader as callbackLoader } from '~/routes/auth/callback';
import { loader as loginLoader } from '~/routes/auth/login';
import { loader as logoutLoader } from '~/routes/auth/logout';

const idToken = { sub: 'session-user', sid: 'session-id' } as IdToken;
const userInfoToken = { sub: 'session-user', sin: '999999998' } as UserinfoToken;

function createArgs(slug: string, session: Session, { provider = 'raoidc' as const, search = '' }: { provider?: 'raoidc' | 'isams'; search?: string } = {}) {
  const url = `https://localhost/auth/${slug}${search}`;
  const logger = mock<Logger>();
  vi.mocked(createLogger).mockReturnValue(logger);
  const auditService = new DefaultAuditService();
  const instrumentationService = mock<InstrumentationService>();
  instrumentationService.createCounter.mockReturnValue({ add: vi.fn() } as unknown as ReturnType<InstrumentationService['createCounter']>);
  const raoidcService = mock<AuthClient>({ callbackPathname: provider === 'isams' ? '/auth/callback' : '/auth/callback/raoidc' });
  raoidcService.generateSignoutRequest.mockResolvedValue('https://provider.invalid/logout');
  raoidcService.handleCallback.mockResolvedValue({ outcome: 'authenticated', idToken, userInfoToken });

  const services = new Map<unknown, unknown>([
    [TYPES.AuditService, auditService],
    [TYPES.InstrumentationService, instrumentationService],
    [TYPES.AuthClient, raoidcService],
    [TYPES.ServerConfig, { AUTH_PROVIDER: provider, AUTH_RASCL_LOGOUT_URL: 'https://rascl.invalid/logout' } as ServerConfig],
  ]);
  const appContainer = mock<AppContainerProvider>();
  appContainer.get.mockImplementation(((serviceIdentifier: unknown) => services.get(serviceIdentifier)) as unknown as AppContainerProvider['get']);
  appContainer.find.mockImplementation(((serviceIdentifier: unknown) => services.get(serviceIdentifier)) as unknown as AppContainerProvider['find']);

  const context = new RouterContextProvider();
  context.set(appContext, { appContainer, session });

  return {
    args: { context, params: {}, request: new Request(url), url: new URL(url), pattern: `/auth/${slug}` },
    route: slug === 'logout' ? ('logout' as const) : ('callback' as const),
    instrumentationService,
    logger,
    raoidcService,
  };
}

async function runLoader(args: ReturnType<typeof createArgs>['args'], route: 'callback' | 'login' | 'logout' = 'callback') {
  const loader = route === 'logout' ? logoutLoader : route === 'login' ? loginLoader : callbackLoader;
  return await contextStorageMiddleware(args, async () => await loader(args));
}

function expectSessionAudit(logger: Logger, eventId: string) {
  expect(logger.audit).toHaveBeenCalledExactlyOnceWith('Audit event recorded', {
    [ATTR_OTEL_EVENT_NAME]: 'cdcp.audit.recorded',
    'cdcp.audit.event_id': eventId,
    'cdcp.user.id': idToken.sub,
  });
}

describe('auth route audit attribution', () => {
  it('attributes the session-created audit to the authenticated user', async () => {
    const session = mock<Session>();
    session.find.mockImplementation(((key: string) => (key === 'authCodeVerifier' || key === 'authNonce' || key === 'authState' ? Option.some('value') : Option.none())) as Session['find']);
    const { args, logger } = createArgs('callback/raoidc', session);

    await runLoader(args);

    expectSessionAudit(logger, 'auth.session-created');
    expect(session.regenerate).toHaveBeenCalledBefore(session.set);
    expect(session.set).toHaveBeenCalledWith('idToken', idToken);
    expect(session.set).toHaveBeenCalledWith('userInfoToken', userInfoToken);
  });

  it.each([
    ['missing SIN', { sub: 'session-user' } as UserinfoToken],
    ['mismatched subjects', { sub: 'other-user', sin: '999999998' } as UserinfoToken],
  ])('attributes login to the ID token subject when user information has %s', async (_label, incompleteUserInfo) => {
    const session = mock<Session>();
    session.find.mockImplementation(((key: string) => (key === 'authCodeVerifier' || key === 'authNonce' || key === 'authState' ? Option.some('value') : Option.none())) as Session['find']);
    const { args, logger, raoidcService } = createArgs('callback/raoidc', session);
    raoidcService.handleCallback.mockResolvedValue({ outcome: 'authenticated', idToken, userInfoToken: incompleteUserInfo });

    await runLoader(args);

    expectSessionAudit(logger, 'auth.session-created');
    expect(session.set).toHaveBeenCalledWith('userInfoToken', incompleteUserInfo);
  });

  it('attributes the session-destroyed audit to the session user', async () => {
    const session = mock<Session>();
    session.has.mockReturnValue(true);
    session.get.mockReturnValue(idToken);
    session.find.mockImplementation(((key: string) => (key === 'userInfoToken' ? Option.some(userInfoToken) : Option.none())) as Session['find']);
    const { args, logger, route } = createArgs('logout', session);

    await runLoader(args, route);

    expectSessionAudit(logger, 'auth.session-destroyed');
    expect(session.destroy).toHaveBeenCalledOnce();
  });

  it.each([
    ['missing user information', Option.none()],
    ['missing SIN', Option.some({ sub: 'session-user' } as UserinfoToken)],
    ['mismatched subjects', Option.some({ sub: 'other-user', sin: '999999998' } as UserinfoToken)],
  ])('attributes logout to the ID token subject with %s', async (_label, incompleteUserInfo) => {
    const session = mock<Session>();
    session.has.mockReturnValue(true);
    session.get.mockReturnValue(idToken);
    session.find.mockImplementation(((key: string) => (key === 'userInfoToken' ? incompleteUserInfo : Option.none())) as Session['find']);
    const { args, logger, route } = createArgs('logout', session);

    await runLoader(args, route);

    expectSessionAudit(logger, 'auth.session-destroyed');
    expect(session.destroy).toHaveBeenCalledOnce();
  });

  it('audits logout as anonymous when the ID token has no subject', async () => {
    const session = mock<Session>();
    session.has.mockReturnValue(true);
    session.get.mockReturnValue({ sid: 'session-id' } as IdToken);
    session.find.mockReturnValue(Option.none());
    const { args, logger, route } = createArgs('logout', session);

    await runLoader(args, route);

    expect(logger.audit).toHaveBeenCalledExactlyOnceWith('Audit event recorded', {
      [ATTR_OTEL_EVENT_NAME]: 'cdcp.audit.recorded',
      'cdcp.audit.event_id': 'auth.session-destroyed',
      'cdcp.user.id': 'anonymous',
    });
    expect(session.destroy).toHaveBeenCalledOnce();
  });

  it('does not create a logout audit without an ID token', async () => {
    const session = mock<Session>();
    session.has.mockReturnValue(false);
    const { args, logger, route } = createArgs('logout', session);

    await expect(runLoader(args, route)).rejects.toMatchObject({ status: 302 });

    expect(logger.audit).not.toHaveBeenCalled();
    expect(session.destroy).not.toHaveBeenCalled();
  });
});

describe('auth logout RP-initiated flow', () => {
  it('passes RAOIDC discriminated sign-out args with sessionId and locale', async () => {
    const session = mock<Session>({ id: 'session-abc' });
    session.has.mockReturnValue(true);
    session.get.mockReturnValue({ sub: 'raoidc-user', sid: 'raoidc-sid' });
    session.find.mockReturnValue(Option.none());
    const { args, raoidcService, route } = createArgs('logout', session, { provider: 'raoidc', search: '?locale=fr' });

    const response = (await runLoader(args, route)) as Response;

    expect(session.destroy).toHaveBeenCalledBefore(raoidcService.generateSignoutRequest);
    expect(raoidcService.generateSignoutRequest).toHaveBeenCalledExactlyOnceWith({
      idToken: { sub: 'raoidc-user', sid: 'raoidc-sid' },
      locale: 'fr',
    });
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe('https://provider.invalid/logout');
  });

  it('destroys the local session before generating the iSAMS sign-out URL and forwards idTokenRaw and locale', async () => {
    const session = mock<Session>({ id: 'session-abc' });
    session.has.mockReturnValue(true);
    session.get.mockReturnValue({ sub: 'isams-user', sid: 'isams-sid' });
    session.find.mockImplementation(((key: string) => (key === 'idTokenRaw' ? Option.some('synthetic-id-token-jwt') : Option.none())) as Session['find']);
    const { args, raoidcService, route } = createArgs('logout', session, { provider: 'isams', search: '?locale=fr' });
    raoidcService.generateSignoutRequest.mockResolvedValue('https://isams.example.test/oauth2/rplogout?id_token_hint=synthetic-id-token-jwt');

    const response = (await runLoader(args, route)) as Response;

    expect(session.destroy).toHaveBeenCalledBefore(raoidcService.generateSignoutRequest);
    expect(raoidcService.generateSignoutRequest).toHaveBeenCalledExactlyOnceWith({
      idToken: { sub: 'isams-user', sid: 'isams-sid' },
      idTokenRaw: 'synthetic-id-token-jwt',
      locale: 'fr',
    });
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe('https://isams.example.test/oauth2/rplogout?id_token_hint=synthetic-id-token-jwt');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
  });

  it('omits idTokenRaw when absent from an iSAMS session', async () => {
    const session = mock<Session>({ id: 'session-abc' });
    session.has.mockReturnValue(true);
    session.get.mockReturnValue({ sub: 'isams-user' });
    session.find.mockReturnValue(Option.none());
    const { args, raoidcService, route } = createArgs('logout', session, { provider: 'isams' });

    await runLoader(args, route);

    expect(raoidcService.generateSignoutRequest).toHaveBeenCalledExactlyOnceWith({ idToken: { sub: 'isams-user' }, locale: 'en' });
  });

  it('does not record a session-destroyed audit if session.destroy() fails', async () => {
    const session = mock<Session>({ id: 'session-abc' });
    session.has.mockReturnValue(true);
    session.get.mockReturnValue({ sub: 'isams-user' });
    session.find.mockReturnValue(Option.none());
    session.destroy.mockRejectedValue(new Error('redis down'));
    const { args, logger, raoidcService, route } = createArgs('logout', session, { provider: 'isams' });

    await expect(runLoader(args, route)).rejects.toThrow('redis down');

    expect(logger.audit).not.toHaveBeenCalled();
    expect(raoidcService.generateSignoutRequest).not.toHaveBeenCalled();
  });

  it('falls back to AUTH_RASCL_LOGOUT_URL with a warning log after destroying the session when provider sign-out generation fails', async () => {
    const session = mock<Session>({ id: 'session-abc' });
    session.has.mockReturnValue(true);
    session.get.mockReturnValue({ sub: 'isams-user' });
    session.find.mockImplementation(((key: string) => (key === 'idTokenRaw' ? Option.some('synthetic-id-token-jwt-canary') : Option.none())) as Session['find']);
    const { args, instrumentationService, logger, raoidcService, route } = createArgs('logout', session, { provider: 'isams' });
    raoidcService.generateSignoutRequest.mockRejectedValue(new AppError('OIDC discovery failed.', ErrorCodes.AUTH_OIDC_CONNECTIVITY_DISCOVERY_FAILED, { meta: { reason: 'end_session_endpoint_missing' } }));

    const response = (await runLoader(args, route)) as Response;

    expect(session.destroy).toHaveBeenCalledOnce();
    expect(logger.audit).toHaveBeenCalledExactlyOnceWith('Audit event recorded', {
      [ATTR_OTEL_EVENT_NAME]: 'cdcp.audit.recorded',
      'cdcp.audit.event_id': 'auth.session-destroyed',
      'cdcp.user.id': 'isams-user',
    });
    expect(logger.warn).toHaveBeenCalledWith('Provider sign-out request generation failed; redirecting to fallback logout URL', {
      'error.type': 'end_session_endpoint_missing',
      'session.id': 'session-abc',
    });
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('synthetic-id-token-jwt-canary');
    expect(instrumentationService.createCounter).toHaveBeenCalledWith('auth.logout.isams.requests.fallback');
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe('https://rascl.invalid/logout');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
  });

  it.each([
    ['unexpected Error', new Error('sensitive upstream error detail')],
    ['AppError with unsafe reason characters', new AppError('OIDC discovery failed.', ErrorCodes.AUTH_OIDC_CONNECTIVITY_DISCOVERY_FAILED, { meta: { reason: 'unsafe detail with spaces!' } })],
  ])('normalizes %s to _OTHER in the fallback warning log', async (_label, thrownError) => {
    const session = mock<Session>({ id: 'session-abc' });
    session.has.mockReturnValue(true);
    session.get.mockReturnValue({ sub: 'isams-user' });
    session.find.mockReturnValue(Option.none());
    const { args, logger, raoidcService, route } = createArgs('logout', session, { provider: 'isams' });
    raoidcService.generateSignoutRequest.mockRejectedValue(thrownError);

    const response = (await runLoader(args, route)) as Response;

    expect(logger.warn).toHaveBeenCalledWith('Provider sign-out request generation failed; redirecting to fallback logout URL', {
      'error.type': '_OTHER',
      'session.id': 'session-abc',
    });
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('sensitive upstream error detail');
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('unsafe detail');
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe('https://rascl.invalid/logout');
  });
});

function createCallbackArgs() {
  const session = mock<Session>();
  session.find.mockImplementation(((key: string) => {
    if (key === 'authReturnUrl') {
      return Option.some('/en/protected/home?lang=en');
    }

    return key === 'authCodeVerifier' || key === 'authNonce' || key === 'authState' ? Option.some('value') : Option.none();
  }) as Session['find']);
  return { session, ...createArgs('callback/raoidc', session) };
}

describe('auth callback state mismatch', () => {
  it('restarts login with the stored return URL instead of failing', async () => {
    const { args, logger, raoidcService, session } = createCallbackArgs();
    raoidcService.handleCallback.mockRejectedValue(new AppError('Callback state differs from expected state.', ErrorCodes.AUTH_OIDC_CALLBACK_STATE_MISMATCH));

    const response = await runLoader(args).catch((error: unknown) => error);

    expect(response).toBeInstanceOf(Response);
    expect((response as Response).status).toBe(302);
    expect((response as Response).headers.get('Location')).toBe(`/auth/login?${new URLSearchParams({ returnto: '/en/protected/home?lang=en' })}`);
    expect(logger.warn).toHaveBeenCalledWith('Authentication callback state does not match; restarting login', expect.objectContaining({ 'error.type': 'authentication_callback_state_mismatch' }));
    expect(session.set).not.toHaveBeenCalledWith('idToken', expect.anything());
    expect(logger.audit).not.toHaveBeenCalled();
  });

  it('rethrows other callback errors', async () => {
    const { args, raoidcService } = createCallbackArgs();
    const providerError = new AppError('Provider error parameter in callback.', ErrorCodes.AUTH_OIDC_CALLBACK_PROVIDER_ERROR);
    raoidcService.handleCallback.mockRejectedValue(providerError);

    await expect(runLoader(args)).rejects.toBe(providerError);
  });

  it('preserves originalId when the same RAOIDC user re-authenticates', async () => {
    const session = mock<Session>();
    session.find.mockImplementation(((key: string) => {
      if (key === 'idToken') {
        return Option.some({ sid: 'old-sid', sub: 'same-sub' } as IdToken);
      }

      if (key === 'authReturnUrl') {
        return Option.some('/en/protected/home');
      }

      return key === 'authCodeVerifier' || key === 'authNonce' || key === 'authState' ? Option.some('value') : Option.none();
    }) as Session['find']);
    const { args, instrumentationService, logger, raoidcService } = createArgs('callback/raoidc', session);
    raoidcService.handleCallback.mockResolvedValue({
      outcome: 'authenticated',
      idToken: { sid: 'new-sid', sub: 'same-sub' } as IdToken,
      userInfoToken: { sub: 'same-sub', sin: '800000002' } as UserinfoToken,
    });

    await runLoader(args);

    expect(session.regenerate).toHaveBeenCalledExactlyOnceWith({ preserveOriginalId: true });
    expect(session.save).toHaveBeenCalledTimes(1);
    expect(instrumentationService.createCounter).toHaveBeenCalledWith('auth.callback.raoidc.requests.session-preserved');
    expect(logger.info).toHaveBeenCalledWith('Re-authenticated same user; preserving session storage', { 'session.id': session.id });
  });

  it('persists handshake state before redirecting from /auth/login', async () => {
    const session = mock<Session>();
    session.find.mockReturnValue(Option.none());
    session.has.mockReturnValue(false);
    const { args, raoidcService } = createArgs('login', session);
    raoidcService.generateSigninRequest.mockResolvedValue({
      authUrl: new URL('https://provider.invalid/authorize?state=state-1'),
      codeVerifier: 'verifier-1',
      nonce: 'nonce-1',
      state: 'state-1',
    });

    const response = await runLoader(args, 'login');

    expect(response).toBeInstanceOf(Response);
    expect((response as Response).status).toBe(302);
    expect(session.save).toHaveBeenCalledTimes(1);
  });

  it('saves rotated session and omits session-preserved telemetry on fresh login', async () => {
    const session = mock<Session>();
    session.find.mockImplementation(((key: string) => (key === 'authCodeVerifier' || key === 'authNonce' || key === 'authState' ? Option.some('value') : Option.none())) as Session['find']);
    const { args, instrumentationService, logger } = createArgs('callback/raoidc', session);

    await runLoader(args);

    expect(session.regenerate).toHaveBeenCalledExactlyOnceWith({ preserveOriginalId: false });
    expect(session.save).toHaveBeenCalledTimes(1);
    expect(instrumentationService.createCounter).not.toHaveBeenCalledWith('auth.callback.raoidc.requests.session-preserved');
    expect(logger.info).not.toHaveBeenCalled();
  });
});
