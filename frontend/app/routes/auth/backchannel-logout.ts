import { ATTR_ERROR_TYPE } from '@opentelemetry/semantic-conventions';
import { ByteSize, Effect, Result, Schema } from 'effect';
import { HttpIncomingMessage, HttpServerRequest } from 'effect/http';

import { AUDIT_EVENT_AUTH_BACKCHANNEL_LOGOUT } from '~/.server/audit/audit-event-ids';
import type { AuditService } from '~/.server/audit/audit-service';
import type { VerifiedBackchannelLogoutToken, VerifyBackchannelLogoutTokenError } from '~/.server/auth/auth-client';
import type { AuthSessionIndex } from '~/.server/auth/auth-session-index';
import { TYPES } from '~/.server/constants';
import { getAppContext } from '~/.server/context/app-context';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';

import type { Route } from './+types/backchannel-logout';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;
const METHOD_NOT_ALLOWED_HEADERS = { 'Cache-Control': 'no-store', Allow: 'POST' } as const;
const MAX_FORM_BODY_SIZE = ByteSize.kibibytes(32);

/**
 * Decodes an `application/x-www-form-urlencoded` body requiring a single non-blank `logout_token` field.
 *
 * `UrlParams.toRecord` maps repeated keys (`logout_token=a&logout_token=b`) to `string[]`, so validating
 * against `Schema.String` rejects missing, blank, and duplicated `logout_token` parameters with `SchemaError`.
 */
const decodeLogoutTokenBody = HttpIncomingMessage.schemaBodyUrlParams(
  Schema.Struct({
    logout_token: Schema.String.check(Schema.isPattern(/\S/)),
  }),
);

type MetricOutcome = 'duplicate' | 'failed' | 'invalid' | 'succeeded';

type ExtractionError = Readonly<{
  message: string;
  errorType: string;
}>;

const EXTRACTION_ERRORS = {
  bodyInvalid: { message: 'Back-channel logout rejected due to unreadable form body', errorType: 'backchannel_logout_body_invalid' },
  bodyTooLarge: { message: 'Back-channel logout rejected due to oversized request body', errorType: 'backchannel_logout_body_too_large' },
  contentTypeInvalid: { message: 'Back-channel logout rejected due to invalid content type', errorType: 'backchannel_logout_content_type_invalid' },
  tokenMissing: { message: 'Back-channel logout rejected due to missing or duplicated logout_token parameter', errorType: 'backchannel_logout_token_missing' },
} as const satisfies Record<string, ExtractionError>;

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

  const recordMetric = (outcome?: MetricOutcome) => {
    const name = outcome ? `auth.backchannel-logout.requests.${outcome}` : 'auth.backchannel-logout.requests';
    instrumentationService.createCounter(name).add(1);
  };

  recordMetric();

  const extractedToken = await extractLogoutToken(request);

  if (Result.isFailure(extractedToken)) {
    log.debug(extractedToken.failure.message, { [ATTR_ERROR_TYPE]: extractedToken.failure.errorType });
    recordMetric('invalid');
    return emptyResponse(400);
  }

  const verificationResult = await appContainer.get(TYPES.AuthClient).verifyBackchannelLogoutToken(extractedToken.success);

  if (Result.isFailure(verificationResult)) {
    return respondToVerificationFailure({ failure: verificationResult.failure, log, recordMetric });
  }

  return await executeLogout({
    auditService: appContainer.get(TYPES.AuditService),
    authSessionIndex: appContainer.get(TYPES.AuthSessionIndex),
    log,
    recordMetric,
    verified: verificationResult.success,
  });
}

/** Builds a status-only OIDC back-channel logout response with `Cache-Control: no-store`. */
function emptyResponse(status: number, headers: HeadersInit = NO_STORE_HEADERS): Response {
  return new Response(null, { status, headers });
}

/** Maps a typed `AuthClient.verifyBackchannelLogoutToken` failure to its OIDC HTTP status, log level, and metric. */
function respondToVerificationFailure({ failure, log, recordMetric }: { readonly failure: VerifyBackchannelLogoutTokenError; readonly log: Logger; readonly recordMetric: (outcome?: MetricOutcome) => void }): Response {
  if (failure._tag === 'BackchannelLogoutUnsupportedError') {
    return emptyResponse(404);
  }

  if (failure._tag === 'LogoutTokenVerificationFailedError') {
    log.error('Back-channel logout verification failed due to downstream provider error', { [ATTR_ERROR_TYPE]: failure.reason });
    recordMetric('failed');
    return emptyResponse(400);
  }

  log.warn('Back-channel logout token verification failed', { [ATTR_ERROR_TYPE]: failure.reason });
  recordMetric('invalid');
  return emptyResponse(400);
}

/**
 * Deduplicates `jti`, destroys all indexed sessions matching the verified `sid`/`sub`, records `jti`
 * only after teardown succeeds (so failed teardowns remain retryable), and emits audit events.
 */
async function executeLogout({
  auditService,
  authSessionIndex,
  log,
  recordMetric,
  verified,
}: {
  readonly auditService: AuditService;
  readonly authSessionIndex: AuthSessionIndex;
  readonly log: Logger;
  readonly recordMetric: (outcome?: MetricOutcome) => void;
  readonly verified: VerifiedBackchannelLogoutToken;
}): Promise<Response> {
  try {
    if (await authSessionIndex.hasProcessedLogoutToken(verified.jti)) {
      log.debug('Duplicate back-channel logout jti ignored as idempotent');
      recordMetric('duplicate');
      return emptyResponse(200);
    }
  } catch {
    log.error('Back-channel logout jti deduplication check failed', { [ATTR_ERROR_TYPE]: 'backchannel_logout_store_error' });
    recordMetric('failed');
    return emptyResponse(400);
  }

  let destroyedSubjects: readonly string[];

  try {
    const target = { ...(verified.sid && { sid: verified.sid }), ...(verified.sub && { sub: verified.sub }) };
    destroyedSubjects = (await authSessionIndex.destroyMatchingSessions(target)).subjects;
  } catch {
    log.error('Back-channel logout failed to destroy matching sessions', { [ATTR_ERROR_TYPE]: 'backchannel_logout_teardown_failed' });
    recordMetric('failed');
    return emptyResponse(400);
  }

  try {
    await authSessionIndex.markLogoutTokenProcessed(verified.jti, verified.dedupTtlSeconds);
  } catch {
    log.warn('Failed to record processed back-channel logout jti after session teardown', { [ATTR_ERROR_TYPE]: 'backchannel_logout_jti_store_failed' });
  }

  auditBackchannelLogout({ auditService, destroyedSubjects, tokenSub: verified.sub });
  recordMetric('succeeded');
  return emptyResponse(200);
}

/**
 * Emits `auth.backchannel-logout` audit records per destroyed subject, falling back to the token's
 * `sub` on a no-op match or an anonymous audit entry for a `sid`-only no-op.
 */
function auditBackchannelLogout({ auditService, destroyedSubjects, tokenSub }: { readonly auditService: AuditService; readonly destroyedSubjects: readonly string[]; readonly tokenSub?: string }): void {
  const subjects = destroyedSubjects.length > 0 ? destroyedSubjects : tokenSub ? [tokenSub] : [];

  if (subjects.length === 0) {
    auditService.createAudit(AUDIT_EVENT_AUTH_BACKCHANNEL_LOGOUT);
    return;
  }

  for (const userId of subjects) {
    auditService.createAudit(AUDIT_EVENT_AUTH_BACKCHANNEL_LOGOUT, { userId });
  }
}

/**
 * Validates `Content-Type: application/x-www-form-urlencoded`, enforces the 32 KiB body limit across
 * both `Content-Length` and streamed bytes via `HttpIncomingMessage.MaxBodySize`, and extracts the
 * single `logout_token` field.
 */
async function extractLogoutToken(request: Request): Promise<Result.Result<string, ExtractionError>> {
  const mediaType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();

  if (mediaType !== 'application/x-www-form-urlencoded') {
    return Result.fail(EXTRACTION_ERRORS.contentTypeInvalid);
  }

  const contentLength = request.headers.get('content-length');

  if (contentLength !== null && !/^\d+$/.test(contentLength.trim())) {
    return Result.fail(EXTRACTION_ERRORS.bodyInvalid);
  }

  const decoded = await Effect.runPromise(Effect.result(decodeLogoutTokenBody(HttpServerRequest.fromWeb(request)).pipe(Effect.provideService(HttpIncomingMessage.MaxBodySize, MAX_FORM_BODY_SIZE))));

  if (Result.isFailure(decoded)) {
    if (Schema.isSchemaError(decoded.failure)) {
      return Result.fail(EXTRACTION_ERRORS.tokenMissing);
    }

    const isTooLarge = decoded.failure.reason._tag === 'RequestParseError' && decoded.failure.reason.reason === 'BodyTooLarge';
    return Result.fail(isTooLarge ? EXTRACTION_ERRORS.bodyTooLarge : EXTRACTION_ERRORS.bodyInvalid);
  }

  return Result.succeed(decoded.success.logout_token);
}
