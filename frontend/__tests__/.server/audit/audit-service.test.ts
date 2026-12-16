import { RouterContextProvider } from 'react-router';

import { ATTR_ERROR_TYPE, ATTR_OTEL_EVENT_NAME } from '@opentelemetry/semantic-conventions';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { DefaultAuditService } from '~/.server/audit/audit-service';
import { userContext } from '~/.server/context/user-context';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { contextStorageMiddleware } from '~/.server/middlewares/context-storage';

function createRequestContext(userId?: string): RouterContextProvider {
  const context = new RouterContextProvider();

  if (userId !== undefined) {
    context.set(userContext, { id: userId, mocked: false, sin: '999999998' });
  }

  return context;
}

async function runInRequestScope(context: RouterContextProvider, fn: () => Promise<void> | void): Promise<void> {
  const url = new URL('https://localhost:3000/en/protected/profile');
  await contextStorageMiddleware({ context, params: {}, request: new Request(url), url, pattern: '' }, async () => {
    await fn();
    return new Response();
  });
}

function auditedUserIds(logger: Logger): unknown[] {
  return vi.mocked(logger.audit).mock.calls.map((args: unknown[]) => (args[1] as Record<string, unknown> | undefined)?.['cdcp.user.id']);
}

describe('DefaultAuditService', () => {
  const logger = mock<Logger>();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(createLogger).mockReturnValue(logger);
  });

  it('records the request user as the actor without mutating caller metadata', async () => {
    const details = Object.freeze({ letterId: 'letter-001' });

    await runInRequestScope(createRequestContext('actor-001'), () => new DefaultAuditService().createAudit('pdf.get', details));

    expect(logger.audit).toHaveBeenCalledExactlyOnceWith('Audit event recorded', {
      [ATTR_OTEL_EVENT_NAME]: 'cdcp.audit.recorded',
      'cdcp.audit.event_id': 'pdf.get',
      'cdcp.letter.id': 'letter-001',
      'cdcp.user.id': 'actor-001',
    });
    expect(details).toEqual({ letterId: 'letter-001' });
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('records an anonymous actor when there is no request user or request scope', async () => {
    const service = new DefaultAuditService();

    await runInRequestScope(createRequestContext(), () => service.createAudit('client-eligibility.number.get'));
    service.createAudit('client-eligibility.number.get');

    expect(logger.audit).toHaveBeenNthCalledWith(1, 'Audit event recorded', {
      [ATTR_OTEL_EVENT_NAME]: 'cdcp.audit.recorded',
      'cdcp.audit.event_id': 'client-eligibility.number.get',
      'cdcp.user.id': 'anonymous',
    });
    expect(auditedUserIds(logger)).toEqual(['anonymous', 'anonymous']);
  });

  it('ignores a caller-supplied actor for a non-authentication event', async () => {
    await runInRequestScope(createRequestContext('context-user'), () => {
      new DefaultAuditService().createAudit('letters.get', { userId: 'spoofed-user' });
    });

    expect(auditedUserIds(logger)).toEqual(['context-user']);
    expect(JSON.stringify(logger.audit.mock.calls)).not.toContain('spoofed-user');
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith('Unapproved audit metadata omitted', {
      [ATTR_ERROR_TYPE]: 'audit_metadata_rejected',
    });
  });

  it.each(['auth.backchannel-logout', 'auth.session-created', 'auth.session-destroyed'] as const)('uses the supplied token subject for %s without a request user', (eventId) => {
    new DefaultAuditService().createAudit(eventId, { userId: 'token-user' });

    expect(logger.audit).toHaveBeenCalledExactlyOnceWith('Audit event recorded', {
      [ATTR_OTEL_EVENT_NAME]: 'cdcp.audit.recorded',
      'cdcp.audit.event_id': eventId,
      'cdcp.user.id': 'token-user',
    });
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it.each(['sso-corr-001', '550e8400-e29b-41d4-a716-446655440000', '12345678-1234-1234-1234-123456789012', 'trace.v1.2', 'isams.prod.550e8400-e29b-41d4-a716-446655440000', 'urn:uuid:550e8400-e29b-41d4-a716-446655440000'])(
    'records valid ssoCorrelationId (%s) for auth.session-created',
    (ssoCorrelationId) => {
      new DefaultAuditService().createAudit('auth.session-created', { userId: 'token-user', ssoCorrelationId });

      expect(logger.audit).toHaveBeenCalledExactlyOnceWith('Audit event recorded', {
        [ATTR_OTEL_EVENT_NAME]: 'cdcp.audit.recorded',
        'cdcp.audit.event_id': 'auth.session-created',
        'cdcp.user.id': 'token-user',
        'cdcp.auth.sso_correlation_id': ssoCorrelationId,
      });
      expect(logger.warn).not.toHaveBeenCalled();
    },
  );

  it.each(['auth.session-destroyed', 'pdf.get'] as const)('omits caller-supplied ssoCorrelationId outside auth.session-created (%s)', async (eventId) => {
    await runInRequestScope(createRequestContext('actor-001'), () => {
      new DefaultAuditService().createAudit(eventId, { ssoCorrelationId: 'spoofed-sso-id' });
    });

    expect(logger.audit).toHaveBeenCalledExactlyOnceWith('Audit event recorded', {
      [ATTR_OTEL_EVENT_NAME]: 'cdcp.audit.recorded',
      'cdcp.audit.event_id': eventId,
      'cdcp.user.id': 'actor-001',
    });
    expect(JSON.stringify(logger.audit.mock.calls)).not.toContain('spoofed-sso-id');
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith('Unapproved audit metadata omitted', {
      [ATTR_ERROR_TYPE]: 'audit_metadata_rejected',
    });
  });

  it.each([
    '999999998',
    '999-999-999',
    'prefix-999999998',
    'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1In0.c2ln',
    'eyJhbGciOiJkaXIiLCJlbmMiOiJBMjU2R0NNIn0..iv.ct.tag',
    'eyJhbGciOiJSU0EtT0FFUCJ9.ek.iv.ct.tag',
    'audit-canary@example.invalid',
    'Bearer synthetic-token',
    '',
    'a'.repeat(256),
  ])('omits an inadmissible ssoCorrelationId canary without leaking it: %s', (badSsoId) => {
    new DefaultAuditService().createAudit('auth.session-created', { userId: 'token-user', ssoCorrelationId: badSsoId });

    expect(logger.audit).toHaveBeenCalledExactlyOnceWith('Audit event recorded', {
      [ATTR_OTEL_EVENT_NAME]: 'cdcp.audit.recorded',
      'cdcp.audit.event_id': 'auth.session-created',
      'cdcp.user.id': 'token-user',
    });
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith('Unapproved audit metadata omitted', {
      [ATTR_ERROR_TYPE]: 'audit_metadata_rejected',
    });
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('audit-canary@example.invalid');
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('999999998');
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('eyJhbGci');
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('Bearer synthetic-token');
  });

  it('uses the supplied token subject for authentication even when a request user exists', async () => {
    await runInRequestScope(createRequestContext('context-user'), () => {
      new DefaultAuditService().createAudit('auth.session-created', { userId: 'token-user' });
    });

    expect(auditedUserIds(logger)).toEqual(['token-user']);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it.each(['999999998', '999-999-999', 'actor@example.invalid', 'Bearer synthetic-token', '', 'a'.repeat(256)])('omits an inadmissible authentication subject: %s', (userId) => {
    new DefaultAuditService().createAudit('auth.session-created', { userId });

    expect(logger.audit).toHaveBeenCalledExactlyOnceWith('Audit event recorded', {
      [ATTR_OTEL_EVENT_NAME]: 'cdcp.audit.recorded',
      'cdcp.audit.event_id': 'auth.session-created',
    });
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith('Unapproved audit metadata omitted', {
      [ATTR_ERROR_TYPE]: 'audit_metadata_rejected',
    });
  });

  it('uses the request user when an authentication event has no supplied subject', async () => {
    await runInRequestScope(createRequestContext('context-user'), () => {
      new DefaultAuditService().createAudit('auth.session-created', { userId: undefined });
    });

    expect(auditedUserIds(logger)).toEqual(['context-user']);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('omits arbitrary metadata and the letter identifier outside PDF audit records', () => {
    const details = {
      letterId: 'letter-001',
      sin: '999999998',
      email: 'audit-canary@example.invalid',
      token: 'audit-token-canary',
      error: new Error('audit-exception-canary'),
    };

    new DefaultAuditService().createAudit('auth.session-created', details);

    expect(logger.audit).toHaveBeenCalledExactlyOnceWith('Audit event recorded', {
      [ATTR_OTEL_EVENT_NAME]: 'cdcp.audit.recorded',
      'cdcp.audit.event_id': 'auth.session-created',
      'cdcp.user.id': 'anonymous',
    });
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith('Unapproved audit metadata omitted', {
      [ATTR_ERROR_TYPE]: 'audit_metadata_rejected',
    });
  });

  it.each(['999999998', '999-999-999', 'actor@example.invalid', 'Bearer synthetic-token', '', 'a'.repeat(256)])('omits an inadmissible request user identifier: %s', async (userId) => {
    await runInRequestScope(createRequestContext(userId), () => new DefaultAuditService().createAudit('letters.get'));

    expect(logger.audit).toHaveBeenCalledExactlyOnceWith('Audit event recorded', {
      [ATTR_OTEL_EVENT_NAME]: 'cdcp.audit.recorded',
      'cdcp.audit.event_id': 'letters.get',
    });
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith('Unapproved audit actor omitted', {
      [ATTR_ERROR_TYPE]: 'audit_metadata_rejected',
    });
  });

  it.each(['application-submit.confirmed', 'protected-application-submit.confirmed', 'benefit-renewal-submit.confirmed', 'protected-renewal-submit.confirmed'] as const)(
    'records applicationId and masked confirmationCode for %s without mutating caller metadata',
    async (eventId) => {
      const details = Object.freeze({
        applicationId: 'c48267e0-f11c-4624-bba2-3501b2c33aa1',
        confirmationCode: '2476124092174',
      });

      await runInRequestScope(createRequestContext('actor-001'), () => new DefaultAuditService().createAudit(eventId, details));

      expect(logger.audit).toHaveBeenCalledExactlyOnceWith('Audit event recorded', {
        [ATTR_OTEL_EVENT_NAME]: 'cdcp.audit.recorded',
        'cdcp.audit.event_id': eventId,
        'cdcp.application.id': 'c48267e0-f11c-4624-bba2-3501b2c33aa1',
        'cdcp.application.confirmation_code': '********92174',
        'cdcp.user.id': 'actor-001',
      });
      expect(JSON.stringify(logger.audit.mock.calls)).not.toContain('2476124092174');
      expect(details).toEqual({
        applicationId: 'c48267e0-f11c-4624-bba2-3501b2c33aa1',
        confirmationCode: '2476124092174',
      });
      expect(logger.warn).not.toHaveBeenCalled();
    },
  );

  it('omits applicationId and confirmationCode outside confirmation audit events', () => {
    new DefaultAuditService().createAudit('application-submit.post', {
      applicationId: 'c48267e0-f11c-4624-bba2-3501b2c33aa1',
      confirmationCode: '2476124092174',
    });

    expect(logger.audit).toHaveBeenCalledExactlyOnceWith('Audit event recorded', {
      [ATTR_OTEL_EVENT_NAME]: 'cdcp.audit.recorded',
      'cdcp.audit.event_id': 'application-submit.post',
      'cdcp.user.id': 'anonymous',
    });
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith('Unapproved audit metadata omitted', {
      [ATTR_ERROR_TYPE]: 'audit_metadata_rejected',
    });
  });

  it.each(['999999998', '999-999-999', 'not-a-uuid', 'actor@example.invalid', 'Bearer synthetic-token', ''])('omits an inadmissible applicationId on confirmation events: %s', (applicationId) => {
    new DefaultAuditService().createAudit('application-submit.confirmed', {
      applicationId,
      confirmationCode: '2476124092174',
    });

    expect(logger.audit).toHaveBeenCalledExactlyOnceWith('Audit event recorded', {
      [ATTR_OTEL_EVENT_NAME]: 'cdcp.audit.recorded',
      'cdcp.audit.event_id': 'application-submit.confirmed',
      'cdcp.application.confirmation_code': '********92174',
      'cdcp.user.id': 'anonymous',
    });
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith('Unapproved audit metadata omitted', {
      [ATTR_ERROR_TYPE]: 'audit_metadata_rejected',
    });
  });

  it.each(['999999998', '999-999-999', '999 999 998', 'token-12345678', 'secret-token', 'actor@example.invalid', '********92174', '---', '', '1'.repeat(65)])('omits an inadmissible confirmationCode on confirmation events: %s', (confirmationCode) => {
    new DefaultAuditService().createAudit('application-submit.confirmed', {
      applicationId: 'c48267e0-f11c-4624-bba2-3501b2c33aa1',
      confirmationCode,
    });

    expect(logger.audit).toHaveBeenCalledExactlyOnceWith('Audit event recorded', {
      [ATTR_OTEL_EVENT_NAME]: 'cdcp.audit.recorded',
      'cdcp.audit.event_id': 'application-submit.confirmed',
      'cdcp.application.id': 'c48267e0-f11c-4624-bba2-3501b2c33aa1',
      'cdcp.user.id': 'anonymous',
    });
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith('Unapproved audit metadata omitted', {
      [ATTR_ERROR_TYPE]: 'audit_metadata_rejected',
    });
  });

  it('does not invoke metadata getters or proxy traps', () => {
    const getter = vi.fn(() => 'private-getter-canary');
    const details = Object.defineProperty({}, 'letterId', { enumerable: true, get: getter });
    const actorDetails = Object.defineProperty({}, 'userId', { enumerable: true, get: getter });
    const confirmationDetails = Object.defineProperties(
      {},
      {
        applicationId: { enumerable: true, get: getter },
        confirmationCode: { enumerable: true, get: getter },
      },
    );
    const ownKeys = vi.fn(() => ['letterId']);
    const proxy = new Proxy({}, { ownKeys });
    const service = new DefaultAuditService();

    service.createAudit('pdf.get', details);
    service.createAudit('auth.session-created', actorDetails);
    service.createAudit('application-submit.confirmed', confirmationDetails);
    service.createAudit('pdf.get', proxy);

    expect(getter).not.toHaveBeenCalled();
    expect(ownKeys).not.toHaveBeenCalled();
    expect(logger.audit).toHaveBeenCalledTimes(4);
    expect(JSON.stringify(logger.audit.mock.calls)).not.toContain('private-getter-canary');
  });

  it('records a syntactically valid unregistered action that reaches runtime', () => {
    // @ts-expect-error -- callers must use a registered audit action
    new DefaultAuditService().createAudit('test.unregistered');

    expect(logger.audit).toHaveBeenCalledExactlyOnceWith('Audit event recorded', {
      [ATTR_OTEL_EVENT_NAME]: 'cdcp.audit.recorded',
      'cdcp.audit.event_id': 'test.unregistered',
      'cdcp.user.id': 'anonymous',
    });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it.each(['actor@example.invalid', '999999998', 'Bearer synthetic-token', 'event\nforgery', 'a'.repeat(129)])('rejects an invalid audit action without logging its value: %s', (eventId) => {
    // @ts-expect-error -- exercise runtime validation of untyped input
    new DefaultAuditService().createAudit(eventId);

    expect(logger.audit).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'Audit record rejected because its action identifier is invalid' }), {
      [ATTR_ERROR_TYPE]: 'audit_event_invalid',
    });
    expect(logger.error.mock.calls[0]?.[0]).toBeInstanceOf(Error);
  });

  it('resolves the request user at call time and isolates concurrent requests sharing one service', async () => {
    const service = new DefaultAuditService();
    const firstContext = createRequestContext();
    let releaseFirst!: () => void;
    const secondDone = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    await Promise.all([
      runInRequestScope(firstContext, async () => {
        service.createAudit('letters.get');
        firstContext.set(userContext, { id: 'first-user', mocked: false, sin: '999999998' });
        await secondDone;
        service.createAudit('letters.get');
      }),
      runInRequestScope(createRequestContext('second-user'), () => {
        service.createAudit('letters.get');
        releaseFirst();
      }),
    ]);

    expect(auditedUserIds(logger)).toEqual(['anonymous', 'second-user', 'first-user']);
  });
});
