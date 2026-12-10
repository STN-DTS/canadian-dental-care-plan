import { ATTR_ERROR_TYPE, ERROR_TYPE_VALUE_OTHER } from '@opentelemetry/semantic-conventions';

import { AUDIT_EVENT_AUTH_BACKCHANNEL_LOGOUT } from '~/.server/audit/audit-event-ids';
import { TYPES } from '~/.server/constants';
import { getAppContext } from '~/.server/context/app-context';
import { createLogger } from '~/.server/logging';
import { isAppError } from '~/errors/app-error';

import type { Route } from './+types/backchannel-logout';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;
const METHOD_NOT_ALLOWED_HEADERS = { 'Cache-Control': 'no-store', Allow: 'POST' } as const;
const MAX_FORM_BODY_BYTES = 32_768;

function getSafeErrorType(error: unknown): string {
  return isAppError(error) && typeof error.meta?.reason === 'string' && /^[A-Za-z0-9_]+$/.test(error.meta.reason) ? error.meta.reason : ERROR_TYPE_VALUE_OTHER;
}

function emptyResponse(status: number, headers: HeadersInit = NO_STORE_HEADERS): Response {
  return new Response(null, { status, headers });
}

async function readBoundedText(request: Request, maxBytes: number): Promise<string | undefined> {
  const contentLengthHeader = request.headers.get('content-length');

  if (contentLengthHeader !== null) {
    const declaredLength = Number(contentLengthHeader);

    if (!Number.isFinite(declaredLength) || declaredLength < 0 || declaredLength > maxBytes) {
      return undefined;
    }
  }

  if (!request.body) {
    return '';
  }

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  for await (const chunk of request.body) {
    totalBytes += chunk.byteLength;

    if (totalBytes > maxBytes) {
      return undefined;
    }

    chunks.push(chunk);
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;

  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return new TextDecoder().decode(combined);
}

/**
 * Rejects non-POST requests to `/auth/backchannel-logout` (`404` when provider does not support
 * back-channel logout, `405 Method Not Allowed` otherwise).
 */
export function loader({ context }: Route.LoaderArgs) {
  const { appContainer } = getAppContext(context);
  const { AUTH_PROVIDER } = appContainer.get(TYPES.ServerConfig);

  if (AUTH_PROVIDER !== 'isams') {
    return emptyResponse(404);
  }

  return emptyResponse(405, METHOD_NOT_ALLOWED_HEADERS);
}

/**
 * OIDC Back-Channel Logout 1.0 receiver (`POST /auth/backchannel-logout`).
 *
 * Returns `404` when the active auth provider does not support back-channel logout,
 * `400` on invalid requests or failed session teardown, and `200` on success (including
 * idempotent retries and requests with no matching active sessions). All responses include
 * `Cache-Control: no-store`.
 */
export async function action({ context, request }: Route.ActionArgs) {
  const { appContainer } = getAppContext(context);
  const { AUTH_PROVIDER } = appContainer.get(TYPES.ServerConfig);

  if (AUTH_PROVIDER !== 'isams') {
    return emptyResponse(404);
  }

  if (request.method !== 'POST') {
    return emptyResponse(405, METHOD_NOT_ALLOWED_HEADERS);
  }

  const log = createLogger('auth.backchannel-logout');
  const instrumentationService = appContainer.get(TYPES.InstrumentationService);
  instrumentationService.createCounter('auth.backchannel-logout.requests').add(1);

  const authClient = appContainer.get(TYPES.AuthClient);

  if (!authClient.verifyBackchannelLogoutToken) {
    return emptyResponse(404);
  }

  const mediaType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();

  if (mediaType !== 'application/x-www-form-urlencoded') {
    log.debug('Back-channel logout rejected due to invalid content type', { [ATTR_ERROR_TYPE]: 'backchannel_logout_content_type_invalid' });
    instrumentationService.createCounter('auth.backchannel-logout.requests.invalid').add(1);
    return emptyResponse(400);
  }

  const rawBody = await readBoundedText(request, MAX_FORM_BODY_BYTES);

  if (rawBody === undefined) {
    log.debug('Back-channel logout rejected due to oversized request body', { [ATTR_ERROR_TYPE]: 'backchannel_logout_body_too_large' });
    instrumentationService.createCounter('auth.backchannel-logout.requests.invalid').add(1);
    return emptyResponse(400);
  }

  const params = new URLSearchParams(rawBody);
  const logoutTokens = params.getAll('logout_token');

  if (logoutTokens.length !== 1 || !logoutTokens[0]?.trim()) {
    log.debug('Back-channel logout rejected due to missing or duplicated logout_token parameter', { [ATTR_ERROR_TYPE]: 'backchannel_logout_token_missing' });
    instrumentationService.createCounter('auth.backchannel-logout.requests.invalid').add(1);
    return emptyResponse(400);
  }

  let verified: Awaited<ReturnType<NonNullable<typeof authClient.verifyBackchannelLogoutToken>>>;

  try {
    verified = await authClient.verifyBackchannelLogoutToken(logoutTokens[0]);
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
