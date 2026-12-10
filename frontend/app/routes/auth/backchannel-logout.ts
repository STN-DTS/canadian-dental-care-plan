import { createContext } from 'react-router';

import { ATTR_ERROR_TYPE, ERROR_TYPE_VALUE_OTHER } from '@opentelemetry/semantic-conventions';

import { AUDIT_EVENT_AUTH_BACKCHANNEL_LOGOUT } from '~/.server/audit/audit-event-ids';
import type { AuthClient } from '~/.server/auth/auth-client';
import { TYPES } from '~/.server/constants';
import { getAppContext } from '~/.server/context/app-context';
import { createLogger } from '~/.server/logging';
import { isAppError } from '~/errors/app-error';

import type { Route } from './+types/backchannel-logout';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;
const METHOD_NOT_ALLOWED_HEADERS = { 'Cache-Control': 'no-store', Allow: 'POST' } as const;

function getSafeErrorType(error: unknown): string {
  return isAppError(error) && typeof error.meta?.reason === 'string' && /^[A-Za-z0-9_]+$/.test(error.meta.reason) ? error.meta.reason : ERROR_TYPE_VALUE_OTHER;
}

function emptyResponse(status: number, headers: HeadersInit = NO_STORE_HEADERS): Response {
  return new Response(null, { status, headers });
}

const backchannelLogoutVerifierContext = createContext<NonNullable<AuthClient['verifyBackchannelLogoutToken']>>();

/**
 * Route middleware that gates `/auth/backchannel-logout` to `AUTH_PROVIDER=isams` (with
 * provider support) and restricts incoming requests to `POST`.
 */
const backchannelLogoutMiddleware: Route.MiddlewareFunction = async ({ context, request }, next) => {
  const { appContainer } = getAppContext(context);
  const { AUTH_PROVIDER } = appContainer.get(TYPES.ServerConfig);
  const authClient = appContainer.get(TYPES.AuthClient);

  if (AUTH_PROVIDER !== 'isams' || !authClient.verifyBackchannelLogoutToken) {
    return emptyResponse(404);
  }

  if (request.method !== 'POST') {
    return emptyResponse(405, METHOD_NOT_ALLOWED_HEADERS);
  }

  context.set(backchannelLogoutVerifierContext, authClient.verifyBackchannelLogoutToken.bind(authClient));
  return await next();
};

export const middleware: Route.MiddlewareFunction[] = [backchannelLogoutMiddleware];

/**
 * OIDC Back-Channel Logout 1.0 receiver (`POST /auth/backchannel-logout`).
 *
 * Returns `400` on invalid requests or failed session teardown, and `200` on success (including
 * idempotent retries and requests with no matching active sessions). All responses include
 * `Cache-Control: no-store`.
 */
export async function action({ context, request }: Route.ActionArgs) {
  const { appContainer } = getAppContext(context);
  const verifyBackchannelLogoutToken = context.get(backchannelLogoutVerifierContext);
  const log = createLogger('auth.backchannel-logout');
  const instrumentationService = appContainer.get(TYPES.InstrumentationService);
  instrumentationService.createCounter('auth.backchannel-logout.requests').add(1);

  const mediaType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();

  if (mediaType !== 'application/x-www-form-urlencoded') {
    log.debug('Back-channel logout rejected due to invalid content type', { [ATTR_ERROR_TYPE]: 'backchannel_logout_content_type_invalid' });
    instrumentationService.createCounter('auth.backchannel-logout.requests.invalid').add(1);
    return emptyResponse(400);
  }

  let formData: FormData;

  try {
    formData = await request.formData();
  } catch {
    log.debug('Back-channel logout rejected due to unreadable form body', { [ATTR_ERROR_TYPE]: 'backchannel_logout_body_invalid' });
    instrumentationService.createCounter('auth.backchannel-logout.requests.invalid').add(1);
    return emptyResponse(400);
  }

  const logoutTokens = formData.getAll('logout_token');
  const logoutToken = logoutTokens.length === 1 && typeof logoutTokens[0] === 'string' ? logoutTokens[0] : undefined;

  if (!logoutToken?.trim()) {
    log.debug('Back-channel logout rejected due to missing or duplicated logout_token parameter', { [ATTR_ERROR_TYPE]: 'backchannel_logout_token_missing' });
    instrumentationService.createCounter('auth.backchannel-logout.requests.invalid').add(1);
    return emptyResponse(400);
  }

  let verified: Awaited<ReturnType<typeof verifyBackchannelLogoutToken>>;

  try {
    verified = await verifyBackchannelLogoutToken(logoutToken);
  } catch (error) {
    log.warn('Back-channel logout token verification failed', { [ATTR_ERROR_TYPE]: getSafeErrorType(error) });
    instrumentationService.createCounter('auth.backchannel-logout.requests.invalid').add(1);
    return emptyResponse(400);
  }

  const authSessionIndex = appContainer.get(TYPES.AuthSessionIndex);

  try {
    if (await authSessionIndex.hasProcessedLogoutToken(verified.jti)) {
      log.debug('Duplicate back-channel logout jti ignored as idempotent');
      instrumentationService.createCounter('auth.backchannel-logout.requests.duplicate').add(1);
      return emptyResponse(200);
    }
  } catch {
    log.error('Back-channel logout jti deduplication check failed', { [ATTR_ERROR_TYPE]: 'backchannel_logout_store_error' });
    instrumentationService.createCounter('auth.backchannel-logout.requests.failed').add(1);
    return emptyResponse(400);
  }

  let result: Awaited<ReturnType<typeof authSessionIndex.destroyMatchingSessions>>;

  try {
    result = await authSessionIndex.destroyMatchingSessions({
      ...(verified.sid ? { sid: verified.sid } : {}),
      ...(verified.sub ? { sub: verified.sub } : {}),
    });
  } catch {
    log.error('Back-channel logout failed to destroy matching sessions', { [ATTR_ERROR_TYPE]: 'backchannel_logout_teardown_failed' });
    instrumentationService.createCounter('auth.backchannel-logout.requests.failed').add(1);
    return emptyResponse(400);
  }

  try {
    await authSessionIndex.markLogoutTokenProcessed(verified.jti, verified.dedupTtlSeconds);
  } catch {
    log.warn('Failed to record processed back-channel logout jti after session teardown', { [ATTR_ERROR_TYPE]: 'backchannel_logout_jti_store_failed' });
  }

  const auditService = appContainer.get(TYPES.AuditService);

  if (result.subjects.length > 0) {
    for (const subject of result.subjects) {
      auditService.createAudit(AUDIT_EVENT_AUTH_BACKCHANNEL_LOGOUT, { userId: subject });
    }
  } else if (verified.sub) {
    auditService.createAudit(AUDIT_EVENT_AUTH_BACKCHANNEL_LOGOUT, { userId: verified.sub });
  } else {
    auditService.createAudit(AUDIT_EVENT_AUTH_BACKCHANNEL_LOGOUT);
  }

  instrumentationService.createCounter('auth.backchannel-logout.requests.succeeded').add(1);
  return emptyResponse(200);
}
