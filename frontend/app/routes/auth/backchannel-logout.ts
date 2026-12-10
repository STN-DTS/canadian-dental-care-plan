import { ATTR_ERROR_TYPE } from '@opentelemetry/semantic-conventions';
import { Result } from 'effect';

import { AUDIT_EVENT_AUTH_BACKCHANNEL_LOGOUT } from '~/.server/audit/audit-event-ids';
import { TYPES } from '~/.server/constants';
import { getAppContext } from '~/.server/context/app-context';
import { createLogger } from '~/.server/logging';

import type { Route } from './+types/backchannel-logout';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;
const METHOD_NOT_ALLOWED_HEADERS = { 'Cache-Control': 'no-store', Allow: 'POST' } as const;
const MAX_FORM_BODY_BYTES = 32_768;

function emptyResponse(status: number, headers: HeadersInit = NO_STORE_HEADERS): Response {
  return new Response(null, { status, headers });
}

type LogoutTokenExtractionError = {
  readonly message: string;
  readonly errorType: string;
};

async function extractLogoutToken(request: Request): Promise<Result.Result<string, LogoutTokenExtractionError>> {
  const mediaType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();

  if (mediaType !== 'application/x-www-form-urlencoded') {
    return Result.fail({ message: 'Back-channel logout rejected due to invalid content type', errorType: 'backchannel_logout_content_type_invalid' });
  }

  const contentLengthHeader = request.headers.get('content-length');

  if (contentLengthHeader !== null) {
    const declaredLength = Number(contentLengthHeader);

    if (!Number.isFinite(declaredLength) || declaredLength < 0 || declaredLength > MAX_FORM_BODY_BYTES) {
      return Result.fail({ message: 'Back-channel logout rejected due to oversized request body', errorType: 'backchannel_logout_body_too_large' });
    }
  }

  let formData: FormData;

  try {
    formData = await request.formData();
  } catch {
    return Result.fail({ message: 'Back-channel logout rejected due to unreadable form body', errorType: 'backchannel_logout_body_invalid' });
  }

  const logoutTokens = formData.getAll('logout_token');
  const logoutToken = logoutTokens.length === 1 && typeof logoutTokens[0] === 'string' ? logoutTokens[0] : undefined;

  if (!logoutToken?.trim()) {
    return Result.fail({ message: 'Back-channel logout rejected due to missing or duplicated logout_token parameter', errorType: 'backchannel_logout_token_missing' });
  }

  return Result.succeed(logoutToken);
}

/**
 * Route middleware that gates `/auth/backchannel-logout` on whether the active auth provider
 * binds `AuthSessionIndex` (back-channel logout capability) and restricts requests to `POST`.
 */
const backchannelLogoutMiddleware: Route.MiddlewareFunction = async ({ context, request }, next) => {
  const { appContainer } = getAppContext(context);

  if (!appContainer.find(TYPES.AuthSessionIndex)) {
    return emptyResponse(404);
  }

  if (request.method !== 'POST') {
    return emptyResponse(405, METHOD_NOT_ALLOWED_HEADERS);
  }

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
  const log = createLogger('auth.backchannel-logout');
  const instrumentationService = appContainer.get(TYPES.InstrumentationService);
  instrumentationService.createCounter('auth.backchannel-logout.requests').add(1);

  const extractedToken = await extractLogoutToken(request);

  if (Result.isFailure(extractedToken)) {
    log.debug(extractedToken.failure.message, { [ATTR_ERROR_TYPE]: extractedToken.failure.errorType });
    instrumentationService.createCounter('auth.backchannel-logout.requests.invalid').add(1);
    return emptyResponse(400);
  }

  const authClient = appContainer.get(TYPES.AuthClient);
  const verificationResult = await authClient.verifyBackchannelLogoutToken(extractedToken.success);

  if (Result.isFailure(verificationResult)) {
    if (verificationResult.failure._tag === 'BackchannelLogoutUnsupportedError') {
      return emptyResponse(404);
    }

    if (verificationResult.failure._tag === 'LogoutTokenVerificationFailedError') {
      log.error('Back-channel logout verification failed due to downstream provider error', { [ATTR_ERROR_TYPE]: verificationResult.failure.reason });
      instrumentationService.createCounter('auth.backchannel-logout.requests.failed').add(1);
      return emptyResponse(400);
    }

    log.warn('Back-channel logout token verification failed', { [ATTR_ERROR_TYPE]: verificationResult.failure.reason });
    instrumentationService.createCounter('auth.backchannel-logout.requests.invalid').add(1);
    return emptyResponse(400);
  }

  const verified = verificationResult.success;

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
