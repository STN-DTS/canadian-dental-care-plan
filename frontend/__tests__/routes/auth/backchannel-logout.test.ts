// @vitest-environment node
import { RouterContextProvider } from 'react-router';

import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { AppContainerProvider } from '~/.server/app-container-provider';
import { AUDIT_EVENT_AUTH_BACKCHANNEL_LOGOUT } from '~/.server/audit/audit-event-ids';
import type { AuditService } from '~/.server/audit/audit-service';
import type { AuthClient } from '~/.server/auth/auth-client';
import type { AuthSessionIndex } from '~/.server/auth/auth-session-index';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import { contextStorageMiddleware } from '~/.server/middlewares/context-storage';
import type { InstrumentationService } from '~/.server/observability/instrumentation-service';
import { createAppError } from '~/.server/utils/error-utils';
import { NoopSession } from '~/.server/web/session';
import { HttpStatusCodes } from '~/constants/http-status-codes';
import { ErrorCodes } from '~/errors/error-codes';
import { action as backchannelLogoutAction, loader as backchannelLogoutLoader } from '~/routes/auth/backchannel-logout';

function createFixture(provider: 'isams' | 'raoidc' = 'isams') {
  const auditService = mock<AuditService>();
  const authClient = mock<AuthClient>();
  const authSessionIndex = mock<AuthSessionIndex>();
  const instrumentationService = mock<InstrumentationService>();
  instrumentationService.createCounter.mockReturnValue({ add: vi.fn() } as unknown as ReturnType<InstrumentationService['createCounter']>);

  authSessionIndex.hasProcessedLogoutToken.mockResolvedValue(false);
  authSessionIndex.destroyMatchingSessions.mockResolvedValue({ destroyedSessionCount: 1, subjects: ['user-123'] });
  authSessionIndex.markLogoutTokenProcessed.mockResolvedValue(undefined);
  authClient.verifyBackchannelLogoutToken = vi.fn().mockResolvedValue({
    jti: 'jti-1',
    iat: 1_700_000_000,
    sid: 'sid-1',
    sub: 'user-123',
    dedupTtlSeconds: 330,
  });

  const services = new Map<unknown, unknown>([
    [TYPES.AuditService, auditService],
    [TYPES.AuthClient, authClient],
    [TYPES.AuthSessionIndex, authSessionIndex],
    [TYPES.InstrumentationService, instrumentationService],
    [TYPES.ServerConfig, { AUTH_PROVIDER: provider } as unknown as ServerConfig],
  ]);

  const appContainer = mock<AppContainerProvider>();
  appContainer.get.mockImplementation(((id: unknown) => services.get(id)) as AppContainerProvider['get']);

  const context = new RouterContextProvider();
  context.set(appContext, { appContainer, session: new NoopSession() });

  const buildRequest = (init?: RequestInit) =>
    new Request('https://cdcp.example.test/auth/backchannel-logout', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'logout_token=signed.jwt.token',
      ...init,
    });

  const runAction = async (request = buildRequest()): Promise<Response> => {
    const url = new URL(request.url);
    const args = { context, params: {}, request, url, pattern: '/auth/backchannel-logout' };
    return (await contextStorageMiddleware(args, async () => await backchannelLogoutAction(args))) as Response;
  };

  const runLoader = async (): Promise<Response> => {
    const request = new Request('https://cdcp.example.test/auth/backchannel-logout', { method: 'GET' });
    const url = new URL(request.url);
    const args = { context, params: {}, request, url, pattern: '/auth/backchannel-logout' };
    return (await contextStorageMiddleware(args, async () => await Promise.resolve(backchannelLogoutLoader(args)))) as Response;
  };

  return { auditService, authClient, authSessionIndex, buildRequest, runAction, runLoader };
}

describe('POST /auth/backchannel-logout', () => {
  it('returns 404 with Cache-Control: no-store when AUTH_PROVIDER is raoidc', async () => {
    const { authClient, authSessionIndex, runAction, runLoader } = createFixture('raoidc');

    const postResponse = await runAction();
    expect(postResponse.status).toBe(404);
    expect(postResponse.headers.get('cache-control')).toBe('no-store');

    const getResponse = await runLoader();
    expect(getResponse.status).toBe(404);
    expect(getResponse.headers.get('cache-control')).toBe('no-store');

    expect(authClient.verifyBackchannelLogoutToken).not.toHaveBeenCalled();
    expect(authSessionIndex.destroyMatchingSessions).not.toHaveBeenCalled();
  });

  it('returns 405 Method Not Allowed on GET when AUTH_PROVIDER is isams', async () => {
    const { runLoader } = createFixture('isams');

    const response = await runLoader();
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('POST');
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('validates logout_token, destroys matching sessions, records jti, audits auth.backchannel-logout, and returns 200 no-store', async () => {
    const { auditService, authClient, authSessionIndex, runAction } = createFixture('isams');

    const response = await runAction();

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(authClient.verifyBackchannelLogoutToken).toHaveBeenCalledExactlyOnceWith('signed.jwt.token');
    expect(authSessionIndex.destroyMatchingSessions).toHaveBeenCalledExactlyOnceWith({ sid: 'sid-1', sub: 'user-123' });
    expect(authSessionIndex.markLogoutTokenProcessed).toHaveBeenCalledExactlyOnceWith('jti-1', 330);
    expect(auditService.createAudit).toHaveBeenCalledExactlyOnceWith(AUDIT_EVENT_AUTH_BACKCHANNEL_LOGOUT, { userId: 'user-123' });
  });

  it('returns idempotent 200 without re-destroying or re-auditing when jti was already processed', async () => {
    const { auditService, authSessionIndex, runAction } = createFixture('isams');
    authSessionIndex.hasProcessedLogoutToken.mockResolvedValue(true);

    const response = await runAction();

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(authSessionIndex.destroyMatchingSessions).not.toHaveBeenCalled();
    expect(authSessionIndex.markLogoutTokenProcessed).not.toHaveBeenCalled();
    expect(auditService.createAudit).not.toHaveBeenCalled();
  });

  it('returns 400 and does not mark jti processed when session teardown fails', async () => {
    const { auditService, authSessionIndex, runAction } = createFixture('isams');
    authSessionIndex.destroyMatchingSessions.mockRejectedValue(new Error('redis down'));

    const response = await runAction();

    expect(response.status).toBe(400);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(authSessionIndex.markLogoutTokenProcessed).not.toHaveBeenCalled();
    expect(auditService.createAudit).not.toHaveBeenCalled();
  });

  it('returns 400 on invalid content type, missing/duplicate logout_token, oversized body, or invalid token', async () => {
    const { authClient, buildRequest, runAction } = createFixture('isams');

    expect((await runAction(buildRequest({ headers: { 'content-type': 'application/json' }, body: '{}' }))).status).toBe(400);
    expect((await runAction(buildRequest({ body: 'other=value' }))).status).toBe(400);
    expect((await runAction(buildRequest({ body: 'logout_token=a&logout_token=b' }))).status).toBe(400);
    expect((await runAction(buildRequest({ body: `logout_token=${'x'.repeat(40_000)}` }))).status).toBe(400);

    authClient.verifyBackchannelLogoutToken = vi.fn().mockRejectedValue(
      createAppError('invalid', ErrorCodes.AUTH_OIDC_BACKCHANNEL_LOGOUT_TOKEN_INVALID, {
        httpStatusCode: HttpStatusCodes.BAD_REQUEST,
        meta: { reason: 'logout_token_nonce_present' },
      }),
    );

    const invalidTokenResponse = await runAction();
    expect(invalidTokenResponse.status).toBe(400);
    expect(invalidTokenResponse.headers.get('cache-control')).toBe('no-store');
  });

  it('audits using token sub when no active sessions matched, or anonymous for sid-only no-op', async () => {
    const { auditService, authClient, authSessionIndex, runAction } = createFixture('isams');
    authSessionIndex.destroyMatchingSessions.mockResolvedValue({ destroyedSessionCount: 0, subjects: [] });

    expect((await runAction()).status).toBe(200);
    expect(auditService.createAudit).toHaveBeenLastCalledWith(AUDIT_EVENT_AUTH_BACKCHANNEL_LOGOUT, { userId: 'user-123' });

    authClient.verifyBackchannelLogoutToken = vi.fn().mockResolvedValue({
      jti: 'jti-2',
      iat: 1_700_000_000,
      sid: 'sid-unknown',
      dedupTtlSeconds: 330,
    });

    expect((await runAction()).status).toBe(200);
    expect(auditService.createAudit).toHaveBeenLastCalledWith(AUDIT_EVENT_AUTH_BACKCHANNEL_LOGOUT);
  });
});
