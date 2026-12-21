import { data, redirectDocument } from 'react-router';

import { ATTR_ERROR_TYPE } from '@opentelemetry/semantic-conventions';
import { ATTR_SESSION_ID } from '@opentelemetry/semantic-conventions/incubating';
import { Option, Redacted, Result } from 'effect';

import { AUDIT_EVENT_AUTH_SESSION_CREATED } from '~/.server/audit/audit-event-ids';
import type { AuthIdToken, AuthUserInfo } from '~/.server/auth/auth-contracts';
import type { AuthHandshakeCookieService } from '~/.server/auth/auth-handshake-cookie-service';
import { isValidAuthState } from '~/.server/auth/auth-handshake-store';
import type { AuthHandshake, AuthHandshakeStore } from '~/.server/auth/auth-handshake-store';
import { calculateAuthSessionCeiling } from '~/.server/auth/auth-session-lifecycle';
import { TYPES } from '~/.server/constants';
import { getAppContext } from '~/.server/context/app-context';
import { getSessionStorageId } from '~/.server/data/session-storage';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { ATTR_CDCP_AUTH_HANDSHAKE_FAILURE_REASON } from '~/.server/logging/log-attributes';
import type { InstrumentationService } from '~/.server/observability/instrumentation-service';
import { createAppError, throwAppError } from '~/.server/utils/error-utils';
import { isSafeReturnUrl } from '~/.server/utils/url-utils';
import type { Session } from '~/.server/web/session';
import { HttpStatusCodes } from '~/constants/http-status-codes';
import { ErrorCodes } from '~/errors/error-codes';
import { toAppErrorPayload } from '~/errors/error-predicates';

import type { Route } from './+types/callback';

const defaultReturnUrl = '/';

type AuthHandshakeFailureReason = 'missing_or_duplicate_state' | 'missing_binding_cookie' | 'handshake_not_found' | 'binding_mismatch';

type ConsumedCallbackHandshake = Readonly<{
  state: string;
  handshake: AuthHandshake;
}>;

type CallbackHandshakeFailure = Readonly<{
  reason: AuthHandshakeFailureReason;
  stateToClear?: string;
}>;

function createNoStoreHeaders(): Headers {
  return new Headers({ 'Cache-Control': 'no-store' });
}

function isActiveAuthenticatedSession(session: Session): boolean {
  const existingIdToken = session.find('idToken');

  if (Option.isNone(existingIdToken)) {
    return false;
  }

  const nowMs = Temporal.Now.instant().epochMilliseconds;
  const storedExpiresAt = session.find('idTokenExpiresAt');

  if (Option.isSome(storedExpiresAt)) {
    return Number.isFinite(storedExpiresAt.value) && storedExpiresAt.value > nowMs;
  }

  const exp = existingIdToken.value.exp;
  return typeof exp === 'number' && Number.isFinite(exp) && exp * 1000 > nowMs;
}

function isSameIdentity(previousIdToken: Option.Option<AuthIdToken>, nextIdToken: AuthIdToken): boolean {
  if (Option.isNone(previousIdToken) || !nextIdToken.sub || previousIdToken.value.sub !== nextIdToken.sub) {
    return false;
  }

  const previousIss = previousIdToken.value.iss;
  const nextIss = nextIdToken.iss;

  if (typeof previousIss === 'string' && typeof nextIss === 'string') {
    return previousIss === nextIss;
  }

  return true;
}

async function consumeCallbackHandshake({
  authHandshakeCookieService,
  authHandshakeStore,
  request,
  url,
}: {
  authHandshakeCookieService: AuthHandshakeCookieService;
  authHandshakeStore: AuthHandshakeStore;
  request: Request;
  url: URL;
}): Promise<Result.Result<ConsumedCallbackHandshake, CallbackHandshakeFailure>> {
  const states = url.searchParams.getAll('state');
  const state = states.length === 1 && isValidAuthState(states[0]) ? states[0] : undefined;

  if (!state) {
    return Result.fail({ reason: 'missing_or_duplicate_state' });
  }

  const bindingToken = await authHandshakeCookieService.readBindingToken(request, state);

  if (Option.isNone(bindingToken)) {
    return Result.fail({ reason: 'missing_binding_cookie' });
  }

  const consumeResult = await authHandshakeStore.consume(state, bindingToken.value);

  if (Result.isSuccess(consumeResult)) {
    return Result.succeed({ state, handshake: consumeResult.success });
  }

  return Result.fail({
    reason: consumeResult.failure._tag === 'AuthHandshakeNotFoundError' ? 'handshake_not_found' : 'binding_mismatch',
    stateToClear: state,
  });
}

async function handleInvalidCallbackHandshake({
  authHandshakeCookieService,
  authProvider,
  instrumentationService,
  log,
  reason,
  session,
  stateToClear,
}: {
  authHandshakeCookieService: AuthHandshakeCookieService;
  authProvider: string;
  instrumentationService: InstrumentationService;
  log: Logger;
  reason: AuthHandshakeFailureReason;
  session: Session;
  stateToClear?: string;
}) {
  const headers = createNoStoreHeaders();

  if (stateToClear) {
    headers.append('Set-Cookie', await authHandshakeCookieService.clearCookie(stateToClear));
  }

  if (isActiveAuthenticatedSession(session)) {
    log.debug('Stale authentication callback received for active session; redirecting to default return URL', {
      [ATTR_ERROR_TYPE]: 'authentication_callback_state_mismatch',
      [ATTR_SESSION_ID]: session.id,
      [ATTR_CDCP_AUTH_HANDSHAKE_FAILURE_REASON]: reason,
    });
    return redirectDocument(defaultReturnUrl, { headers });
  }

  instrumentationService.createCounter(`auth.callback.${authProvider}.requests.state-mismatch`).add(1);
  log.warn('Authentication callback state does not match; rejecting callback', {
    [ATTR_ERROR_TYPE]: 'authentication_callback_state_mismatch',
    [ATTR_SESSION_ID]: session.id,
    [ATTR_CDCP_AUTH_HANDSHAKE_FAILURE_REASON]: reason,
  });
  const appError = createAppError('Authentication callback state does not match.', ErrorCodes.AUTH_OIDC_CALLBACK_STATE_MISMATCH, {
    httpStatusCode: HttpStatusCodes.BAD_REQUEST,
  });
  throw data(toAppErrorPayload(appError), { status: HttpStatusCodes.BAD_REQUEST, headers });
}

/**
 * Provider-neutral OAuth 2.0 / OIDC callback handler.
 * Gates requests against `authClient.callbackPathname` and delegates identity/session
 * capabilities (`AccountMapperService`, `AuthSessionIndex`, 3-tier ceiling) via DI.
 */
export async function loader({ request, url }: Route.LoaderArgs) {
  const { appContainer, session } = getAppContext();
  const { AUTH_PROVIDER } = appContainer.get(TYPES.ServerConfig);
  const authClient = appContainer.get(TYPES.AuthClient);

  if (url.pathname !== authClient.callbackPathname) {
    return Response.json(null, { status: 404, headers: createNoStoreHeaders() });
  }

  const log = createLogger(`auth.callback.${AUTH_PROVIDER}`);
  log.debug('Handling authentication callback request');
  const instrumentationService = appContainer.get(TYPES.InstrumentationService);
  instrumentationService.createCounter(`auth.callback.${AUTH_PROVIDER}.requests`).add(1);

  const authHandshakeCookieService = appContainer.get(TYPES.AuthHandshakeCookieService);
  const authHandshakeStore = appContainer.get(TYPES.AuthHandshakeStore);
  const handshakeResult = await consumeCallbackHandshake({ authHandshakeCookieService, authHandshakeStore, request, url });

  if (Result.isFailure(handshakeResult)) {
    return await handleInvalidCallbackHandshake({
      authHandshakeCookieService,
      authProvider: AUTH_PROVIDER,
      instrumentationService,
      log,
      reason: handshakeResult.failure.reason,
      session,
      stateToClear: handshakeResult.failure.stateToClear,
    });
  }

  const { handshake, state } = handshakeResult.success;
  const returnUrl = isSafeReturnUrl(handshake.returnUrl) ? handshake.returnUrl : defaultReturnUrl;
  const redirectUri = new URL(authClient.callbackPathname, url.origin).href;
  const callbackResult = await authClient.handleCallback({
    requestUrl: url,
    codeVerifier: handshake.codeVerifier,
    ...(handshake.maxAge !== undefined && { expectedMaxAge: handshake.maxAge }),
    expectedNonce: handshake.nonce,
    expectedState: state,
    redirectUri,
  });

  let userInfoToken: AuthUserInfo = callbackResult.userInfoToken;
  let applicationGuid: string | undefined;
  const ssoCorrelationId = callbackResult.ssoCorrelationId;

  const accountMapperService = appContainer.find(TYPES.AccountMapperService);

  if (accountMapperService && !userInfoToken.sin) {
    if (!callbackResult.accessToken) {
      throwAppError('Access token is required to resolve user identity via AccountMapper.', ErrorCodes.AUTH_OIDC_CONNECTIVITY_TOKEN_RESPONSE_INVALID);
    }

    const accountUserInfo = await accountMapperService.getUserInfo({
      accessToken: Redacted.make(callbackResult.accessToken),
      ...(ssoCorrelationId ? { ssoCorrelationId } : {}),
    });

    applicationGuid = accountUserInfo.applicationGuid;
    userInfoToken = {
      ...userInfoToken,
      sin: Redacted.value(accountUserInfo.sin),
    };
  }

  const previousAuthCeilingAt = Option.getOrUndefined(session.find('authCeilingAt'));
  const preserveOriginalId = isSameIdentity(session.find('idToken'), callbackResult.idToken);

  let loginTimeMs: number | undefined;
  let ceilingAt: number | undefined;

  if (callbackResult.sessionMaxLifetimeSeconds !== undefined) {
    loginTimeMs = Temporal.Now.instant().epochMilliseconds;
    ceilingAt = calculateAuthSessionCeiling({
      loginTimeMs,
      maxLifetimeSeconds: callbackResult.sessionMaxLifetimeSeconds,
      ...(callbackResult.authTime !== undefined && { authTimeMs: callbackResult.authTime }),
      ...(callbackResult.idTokenExpiresAt !== undefined && { idTokenExpiresAtMs: callbackResult.idTokenExpiresAt }),
      preserveOriginalId,
      ...(previousAuthCeilingAt !== undefined && { previousAuthCeilingAtMs: previousAuthCeilingAt }),
    });

    if (!(ceilingAt > loginTimeMs)) {
      throwAppError('Authentication session lifetime has already expired.', ErrorCodes.AUTH_OIDC_CONNECTIVITY_TOKEN_RESPONSE_INVALID);
    }
  }

  log.debug('Regenerating session after authentication to rotate session ID and clear prior session data');
  await session.regenerate({ preserveOriginalId });

  log.debug('Storing auth tokens and userinfo in session');
  session.set('idToken', callbackResult.idToken);
  session.set('userInfoToken', userInfoToken);

  if (callbackResult.idTokenRaw) {
    session.set('idTokenRaw', callbackResult.idTokenRaw);
  }

  if (callbackResult.accessToken) {
    session.set('accessToken', callbackResult.accessToken);
  }

  if (applicationGuid !== undefined) {
    session.set('applicationGuid', applicationGuid);
  }

  if (callbackResult.accessTokenExpiresAt !== undefined) {
    session.set('accessTokenExpiresAt', callbackResult.accessTokenExpiresAt);
  }

  if (callbackResult.authTime !== undefined) {
    session.set('authTime', callbackResult.authTime);
  }

  if (callbackResult.idTokenExpiresAt !== undefined) {
    session.set('idTokenExpiresAt', callbackResult.idTokenExpiresAt);
  }

  if (callbackResult.refreshToken) {
    session.set('refreshToken', callbackResult.refreshToken);
  }

  if (loginTimeMs !== undefined && ceilingAt !== undefined) {
    session.set('authLastActivityAt', loginTimeMs);
    session.set('authCeilingAt', ceilingAt);
  }

  const authSessionIndex = appContainer.find(TYPES.AuthSessionIndex);

  if (authSessionIndex) {
    session.set('authSessionIndexTouchedAt', loginTimeMs ?? Temporal.Now.instant().epochMilliseconds);

    // Persist the rotated session before indexing it so a concurrent back-channel logout
    // cannot miss an unsaved session and have Express resurrect it on response end.
    await session.save();

    try {
      await authSessionIndex.registerSession({
        sessionId: session.id,
        storageId: getSessionStorageId(session),
        sub: callbackResult.idToken.sub,
        ...(callbackResult.idToken.sid ? { sid: callbackResult.idToken.sid } : {}),
      });
    } catch (error) {
      await session.destroy().catch(() => {
        log.warn('Failed to roll back session after back-channel logout index registration error', {
          [ATTR_ERROR_TYPE]: 'auth_session_rollback_failed',
          [ATTR_SESSION_ID]: session.id,
        });
      });
      throw error;
    }
  } else {
    // Persist the rotated session before sending the 302 redirect so the browser's
    // follow-up request cannot race ahead of the store write.
    await session.save();
  }

  if (preserveOriginalId) {
    log.info('Re-authenticated same user; preserving session storage', { [ATTR_SESSION_ID]: session.id });
    instrumentationService.createCounter(`auth.callback.${AUTH_PROVIDER}.requests.session-preserved`).add(1);
  }

  log.debug('Authentication successful; redirecting to application');
  const auditService = appContainer.get(TYPES.AuditService);
  auditService.createAudit(AUDIT_EVENT_AUTH_SESSION_CREATED, {
    userId: callbackResult.idToken.sub,
    ...(ssoCorrelationId ? { ssoCorrelationId } : {}),
  });
  instrumentationService.createCounter(`auth.callback.${AUTH_PROVIDER}.requests.authenticated`).add(1);

  const headers = createNoStoreHeaders();
  headers.append('Set-Cookie', await authHandshakeCookieService.clearCookie(state));

  return redirectDocument(returnUrl, { headers });
}
