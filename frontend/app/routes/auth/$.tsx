import { data, redirectDocument } from 'react-router';

import { ATTR_ERROR_TYPE, ATTR_URL_PATH } from '@opentelemetry/semantic-conventions';
import { ATTR_SESSION_ID } from '@opentelemetry/semantic-conventions/incubating';
import { Option, Result } from 'effect';

import { AUDIT_EVENT_AUTH_SESSION_CREATED, AUDIT_EVENT_AUTH_SESSION_DESTROYED } from '~/.server/audit/audit-event-ids';
import type { AuthHandshakeCookieService } from '~/.server/auth/auth-handshake-cookie-service';
import { isValidAuthState } from '~/.server/auth/auth-handshake-store';
import type { AuthHandshake, AuthHandshakeStore } from '~/.server/auth/auth-handshake-store';
import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { ATTR_CDCP_AUTH_HANDSHAKE_FAILURE_REASON } from '~/.server/logging/log-attributes';
import type { InstrumentationService } from '~/.server/observability/instrumentation-service';
import { createAppError } from '~/.server/utils/error-utils';
import type { IdToken } from '~/.server/utils/raoidc-utils';
import { generateCallbackUri } from '~/.server/utils/raoidc-utils';
import type { Session } from '~/.server/web/session';
import { HttpStatusCodes } from '~/constants/http-status-codes';
import { ErrorCodes } from '~/errors/error-codes';
import { toAppErrorPayload } from '~/errors/error-predicates';
import type { RouteHandleData } from '~/utils/route-utils';

import type { Route } from './+types/$';

const defaultProviderId = 'raoidc';
const defaultReturnUrl = '/';

type AuthHandshakeFailureReason = 'missing_or_duplicate_state' | 'missing_binding_cookie' | 'handshake_not_found' | 'binding_mismatch';

export const handle = {
  i18nPreloadNamespace: 'gcweb',
} as const satisfies RouteHandleData;

function createNoStoreHeaders(): Headers {
  return new Headers({ 'Cache-Control': 'no-store' });
}

function isIdTokenActive(idToken: IdToken): boolean {
  return Number.isFinite(idToken.exp) && idToken.exp * 1000 > Temporal.Now.instant().epochMilliseconds;
}

function isSameIdentity(previousIdToken: Option.Option<IdToken>, nextIdToken: IdToken): boolean {
  return Option.isSome(previousIdToken) && Boolean(nextIdToken.sub) && Boolean(nextIdToken.iss) && previousIdToken.value.sub === nextIdToken.sub && previousIdToken.value.iss === nextIdToken.iss;
}

/**
 * Checks if a given return URL is safe to redirect to. A safe return URL is one that is a relative path (starts with a
 * single "/"), is not protocol-relative (does not start with "//"), and does not contain any backslashes, which could
 * indicate an attempt at an open redirect or other malicious behavior.
 *
 * @param returnUrl The URL to check.
 * @returns `true` if the URL is safe, `false` otherwise.
 */
function isSafeReturnUrl(returnUrl: string) {
  return (
    returnUrl.startsWith('/') && // Must start with a single slash to be considered a relative path
    !returnUrl.startsWith('//') && // Must not start with double slashes, which could indicate a protocol-relative URL
    !returnUrl.includes('\\') // Must not contain backslashes, which could be used in certain types of attacks
  );
}

/**
 * A do-all authentication handler for the application
 */
export async function loader({ context, params, request, url }: Route.LoaderArgs) {
  const { appContainer } = context.get(appContext);
  const log = createLogger('auth.$/loader');
  const { '*': slug } = params;
  const instrumentationService = appContainer.get(TYPES.InstrumentationService);

  switch (slug) {
    case 'login': {
      return handleLoginRequest({ context, url });
    }

    case 'logout': {
      return await handleLogoutRequest({ context, url });
    }

    case 'login/raoidc': {
      return await handleRaoidcLoginRequest({ context, request, url });
    }

    case 'callback/raoidc': {
      return await handleRaoidcCallbackRequest({ context, request, url });
    }

    default: {
      log.debug('Unknown authentication route requested', { [ATTR_URL_PATH]: url.pathname, [ATTR_ERROR_TYPE]: 'unknown_authentication_route' });

      instrumentationService.createCounter('auth.unknown.requests').add(1);
      throw data(null, { status: HttpStatusCodes.NOT_FOUND, headers: createNoStoreHeaders() });
    }
  }
}

export default function AuthRoute() {
  return null;
}

/**
 * Handler for /auth/login requests
 */
function handleLoginRequest({ context, url }: Pick<Route.LoaderArgs, 'context' | 'url'>) {
  const { appContainer } = context.get(appContext);
  const log = createLogger('auth.$/handleLoginRequest');
  log.debug('Handling login request');
  const instrumentationService = appContainer.get(TYPES.InstrumentationService);
  instrumentationService.createCounter('auth.login.requests').add(1);

  const loginUrl = new URL(`/auth/login/${defaultProviderId}`, url);
  loginUrl.search = url.search;

  log.debug('Redirecting to default authentication provider', { [ATTR_URL_PATH]: loginUrl.pathname });
  return redirectDocument(loginUrl.href, { headers: createNoStoreHeaders() });
}

async function handleLogoutRequest({ context, url }: Pick<Route.LoaderArgs, 'context' | 'url'>) {
  const { appContainer, session } = context.get(appContext);
  const log = createLogger('auth.$/handleLogoutRequest');
  log.debug('Handling RAOIDC logout request');
  const instrumentationService = appContainer.get(TYPES.InstrumentationService);
  instrumentationService.createCounter('auth.logout.requests').add(1);

  const { AUTH_RASCL_LOGOUT_URL } = appContainer.get(TYPES.ServerConfig);

  if (!session.has('idToken')) {
    log.debug('User has not authenticated; bypassing RAOIDC logout and redirecting to RASCL logout');
    instrumentationService.createCounter('auth.logout.requests.unauthenticated').add(1);
    throw redirectDocument(AUTH_RASCL_LOGOUT_URL, { headers: createNoStoreHeaders() });
  }

  const idToken: IdToken = session.get('idToken');
  const detectedLocale = url.searchParams.get('locale');
  const locale: AppLocale = detectedLocale === 'fr' ? 'fr' : 'en';

  const raoidcService = appContainer.get(TYPES.RaoidcService);
  const signoutUrl = raoidcService.generateSignoutRequest({ sessionId: idToken.sid, locale });

  log.debug('Destroying application session before provider logout', { [ATTR_SESSION_ID]: session.id });
  const auditService = appContainer.get(TYPES.AuditService);
  auditService.createAudit(AUDIT_EVENT_AUTH_SESSION_DESTROYED, { userId: idToken.sub });

  await session.destroy();
  return redirectDocument(signoutUrl, { headers: createNoStoreHeaders() });
}

/**
 * Handler for /auth/login/raoidc requests
 */
async function handleRaoidcLoginRequest({ context, request, url }: Pick<Route.LoaderArgs, 'context' | 'request' | 'url'>) {
  const { appContainer } = context.get(appContext);
  const log = createLogger('auth.$/handleRaoidcLoginRequest');
  log.debug('Handling RAOIDC login request');
  const instrumentationService = appContainer.get(TYPES.InstrumentationService);
  instrumentationService.createCounter('auth.login.raoidc.requests').add(1);

  const { origin, searchParams } = url;
  const returnUrl = searchParams.get('returnto');

  if (returnUrl && !isSafeReturnUrl(returnUrl)) {
    log.debug('Invalid authentication return URL', { [ATTR_ERROR_TYPE]: 'invalid_authentication_return_url' });
    instrumentationService.createCounter('auth.login.raoidc.requests.invalid-return-url').add(1);

    throw data(null, { status: HttpStatusCodes.BAD_REQUEST, headers: createNoStoreHeaders() });
  }

  const redirectUri = generateCallbackUri(origin, 'raoidc');

  const raoidcService = appContainer.get(TYPES.RaoidcService);
  const { authUrl, codeVerifier, nonce, state } = await raoidcService.generateSigninRequest(redirectUri);

  const authHandshakeStore = appContainer.get(TYPES.AuthHandshakeStore);
  const { bindingToken } = await authHandshakeStore.create({
    state,
    codeVerifier,
    nonce,
    returnUrl: returnUrl ?? defaultReturnUrl,
  });

  const authHandshakeCookieService = appContainer.get(TYPES.AuthHandshakeCookieService);
  const headers = createNoStoreHeaders();

  for (const cookieHeader of await authHandshakeCookieService.issueCookies({ request, state, bindingToken })) {
    headers.append('Set-Cookie', cookieHeader);
  }

  log.debug('Redirecting to RAOIDC sign-in');
  return redirectDocument(authUrl.href, { headers });
}

type ConsumedCallbackHandshake = Readonly<{
  state: string;
  handshake: AuthHandshake;
}>;

type CallbackHandshakeFailure = Readonly<{
  reason: AuthHandshakeFailureReason;
  stateToClear?: string;
}>;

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
  instrumentationService,
  log,
  reason,
  session,
  stateToClear,
}: {
  authHandshakeCookieService: AuthHandshakeCookieService;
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

  const existingIdToken = session.find('idToken');

  if (Option.isSome(existingIdToken) && isIdTokenActive(existingIdToken.value)) {
    log.debug('Stale authentication callback received for active session; redirecting to default return URL', {
      [ATTR_ERROR_TYPE]: 'authentication_callback_state_mismatch',
      [ATTR_SESSION_ID]: session.id,
      [ATTR_CDCP_AUTH_HANDSHAKE_FAILURE_REASON]: reason,
    });
    return redirectDocument(defaultReturnUrl, { headers });
  }

  instrumentationService.createCounter('auth.callback.raoidc.requests.state-mismatch').add(1);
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
 * Handler for /auth/callback/raoidc requests
 */
async function handleRaoidcCallbackRequest({ context, request, url }: Pick<Route.LoaderArgs, 'context' | 'request' | 'url'>) {
  const { appContainer, session } = context.get(appContext);
  const log = createLogger('auth.$/handleRaoidcCallbackRequest');
  log.debug('Handling RAOIDC callback request');
  const instrumentationService = appContainer.get(TYPES.InstrumentationService);
  instrumentationService.createCounter('auth.callback.raoidc.requests').add(1);

  const authHandshakeCookieService = appContainer.get(TYPES.AuthHandshakeCookieService);
  const authHandshakeStore = appContainer.get(TYPES.AuthHandshakeStore);
  const handshakeResult = await consumeCallbackHandshake({ authHandshakeCookieService, authHandshakeStore, request, url });

  if (Result.isFailure(handshakeResult)) {
    return await handleInvalidCallbackHandshake({
      authHandshakeCookieService,
      instrumentationService,
      log,
      reason: handshakeResult.failure.reason,
      session,
      stateToClear: handshakeResult.failure.stateToClear,
    });
  }

  const { handshake, state } = handshakeResult.success;
  const raoidcService = appContainer.get(TYPES.RaoidcService);
  const redirectUri = generateCallbackUri(url.origin, 'raoidc');
  const { idToken, userInfoToken } = await raoidcService.handleCallback({
    requestUrl: url,
    codeVerifier: handshake.codeVerifier,
    expectedNonce: handshake.nonce,
    expectedState: state,
    redirectUri,
  });

  const sameUser = isSameIdentity(session.find('idToken'), idToken);

  log.debug('Regenerating session after authentication to rotate session ID');
  await session.regenerate({ preserveOriginalId: sameUser });
  session.set('idToken', idToken);
  session.set('userInfoToken', userInfoToken);
  await session.save();

  log.debug('RAOIDC login successful; redirecting to application');
  const auditService = appContainer.get(TYPES.AuditService);
  auditService.createAudit(AUDIT_EVENT_AUTH_SESSION_CREATED, { userId: idToken.sub });

  const returnUrl = isSafeReturnUrl(handshake.returnUrl) ? handshake.returnUrl : defaultReturnUrl;
  const headers = createNoStoreHeaders();
  headers.append('Set-Cookie', await authHandshakeCookieService.clearCookie(state));

  return redirectDocument(returnUrl, { headers });
}
