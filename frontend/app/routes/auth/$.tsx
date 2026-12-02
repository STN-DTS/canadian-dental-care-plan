import { redirectDocument } from 'react-router';

import { trace } from '@opentelemetry/api';
import { ATTR_ERROR_TYPE, ATTR_URL_PATH } from '@opentelemetry/semantic-conventions';
import { ATTR_SESSION_ID } from '@opentelemetry/semantic-conventions/incubating';
import { Option } from 'effect';

import { AUDIT_EVENT_AUTH_SESSION_CREATED, AUDIT_EVENT_AUTH_SESSION_DESTROYED } from '~/.server/audit/audit-event-ids';
import { usesRaoidc } from '~/.server/auth/auth-provider-config-schema';
import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { ATTR_CDCP_AUTH_MISSING_SESSION_FIELDS } from '~/.server/logging/log-attributes';
import type { InstrumentationService } from '~/.server/observability/instrumentation-service';
import { throwAppError } from '~/.server/utils/error-utils';
import { recordError } from '~/.server/utils/otel-instrumentation-utils';
import type { IdToken } from '~/.server/utils/raoidc-utils';
import { generateCallbackUri } from '~/.server/utils/raoidc-utils';
import { HttpStatusCodes } from '~/constants/http-status-codes';
import { isAppError } from '~/errors/app-error';
import { ErrorCodes } from '~/errors/error-codes';

import type { Route } from './+types/$';

const defaultReturnUrl = '/';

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
export async function loader({ context, params, url }: Route.LoaderArgs) {
  const { appContainer } = context.get(appContext);
  const log = createLogger('auth.$/loader');
  const { '*': slug } = params;
  const instrumentationService = appContainer.get(TYPES.InstrumentationService);
  const serverConfig = appContainer.get(TYPES.ServerConfig);
  const isRaoidc = usesRaoidc(serverConfig);
  const isOidc = serverConfig.AUTH_PROVIDER === 'oidc';

  // Only the configured provider's routes are served, so there is no fallback between providers.
  switch (true) {
    case slug === 'login': {
      return handleLoginRequest({ context, url });
    }

    case slug === 'logout': {
      return await handleLogoutRequest({ context, url });
    }

    case slug === 'login/raoidc' && isRaoidc: {
      return await handleRaoidcLoginRequest({ context, url });
    }

    case slug === 'callback/raoidc' && isRaoidc: {
      return await handleRaoidcCallbackRequest({ context, url });
    }

    case slug === 'login/oidc' && isOidc: {
      return await withOidcErrorResponse(async () => await handleOidcLoginRequest({ context }), log, instrumentationService);
    }

    case slug === 'callback/oidc' && isOidc: {
      return await withOidcErrorResponse(async () => await handleOidcCallbackRequest({ context, url }), log, instrumentationService);
    }

    default: {
      log.debug('Unknown authentication route requested', { [ATTR_URL_PATH]: url.pathname, [ATTR_ERROR_TYPE]: 'unknown_authentication_route' });

      instrumentationService.createCounter('auth.unknown.requests').add(1);
      return Response.json(null, { status: 404 });
    }
  }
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

  const loginUrl = new URL(`/auth/login/${getLoginProviderId(appContainer.get(TYPES.ServerConfig))}`, url);
  loginUrl.search = url.search;

  log.debug('Redirecting to default authentication provider', { [ATTR_URL_PATH]: loginUrl.pathname });
  return redirectDocument(loginUrl.href);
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
    throw redirectDocument(AUTH_RASCL_LOGOUT_URL);
  }

  const idToken: IdToken = session.get('idToken');
  const detectedLocale = url.searchParams.get('locale');
  const locale: AppLocale = detectedLocale === 'fr' ? 'fr' : 'en';

  const authService = appContainer.get(TYPES.AuthService);
  const signoutUrl = authService.generateSignoutRequest({ sessionId: idToken.sid, locale });

  log.debug('Destroying application session before provider logout', { [ATTR_SESSION_ID]: session.id });
  const auditService = appContainer.get(TYPES.AuditService);
  auditService.createAudit(AUDIT_EVENT_AUTH_SESSION_DESTROYED, { userId: idToken.sub });

  await session.destroy();
  return redirectDocument(signoutUrl);
}

/**
 * Handler for /auth/login/raoidc requests
 */
async function handleRaoidcLoginRequest({ context, url }: Pick<Route.LoaderArgs, 'context' | 'url'>) {
  const { appContainer, session } = context.get(appContext);
  const log = createLogger('auth.$/handleRaoidcLoginRequest');
  log.debug('Handling RAOIDC login request');
  const instrumentationService = appContainer.get(TYPES.InstrumentationService);
  instrumentationService.createCounter('auth.login.raoidc.requests').add(1);

  const { origin, searchParams } = url;
  const returnUrl = searchParams.get('returnto');

  if (returnUrl && !isSafeReturnUrl(returnUrl)) {
    log.debug('Invalid authentication return URL', { [ATTR_ERROR_TYPE]: 'invalid_authentication_return_url' });
    instrumentationService.createCounter('auth.login.raoidc.requests.invalid-return-url').add(1);

    return Response.json(null, { status: 400 });
  }

  const redirectUri = generateCallbackUri(origin, 'raoidc');

  const authService = appContainer.get(TYPES.AuthService);
  const { authUrl, codeVerifier, state } = await authService.generateSigninRequest(redirectUri);

  log.debug('Regenerate session to prevent fixation and wipe prior session data');
  await session.regenerate();

  log.debug('Storing [codeVerifier] and [state] in session for future validation');
  session.set('authCodeVerifier', codeVerifier);
  session.set('authReturnUrl', returnUrl ?? defaultReturnUrl);
  session.set('authState', state);

  log.debug('Redirecting to RAOIDC sign-in');
  return redirectDocument(authUrl.href);
}

/**
 * Handler for /auth/callback/raoidc requests
 */
async function handleRaoidcCallbackRequest({ context, url }: Pick<Route.LoaderArgs, 'context' | 'url'>) {
  const { appContainer, session } = context.get(appContext);
  const log = createLogger('auth.$/handleRaoidcCallbackRequest');
  log.debug('Handling RAOIDC callback request');
  const instrumentationService = appContainer.get(TYPES.InstrumentationService);
  instrumentationService.createCounter('auth.callback.raoidc.requests').add(1);

  const authService = appContainer.get(TYPES.AuthService);
  const codeVerifier = session.find('authCodeVerifier');
  const rawReturnUrl = Option.getOrElse(session.find('authReturnUrl'), () => defaultReturnUrl);
  const returnUrl = isSafeReturnUrl(rawReturnUrl) ? rawReturnUrl : defaultReturnUrl;
  const state = session.find('authState');

  if (Option.isNone(codeVerifier) || Option.isNone(state)) {
    const missingSessionKeys: string[] = [];

    if (Option.isNone(codeVerifier)) {
      missingSessionKeys.push('authCodeVerifier');
    }

    if (Option.isNone(state)) {
      missingSessionKeys.push('authState');
    }

    const authLoginUrl = `/auth/login?${new URLSearchParams({ returnto: returnUrl })}`;
    log.debug('Authentication callback session data is missing; restarting login', {
      [ATTR_ERROR_TYPE]: 'authentication_callback_session_missing',
      [ATTR_SESSION_ID]: session.id,
      [ATTR_CDCP_AUTH_MISSING_SESSION_FIELDS]: missingSessionKeys,
    });
    instrumentationService.createCounter('auth.callback.raoidc.requests.stale-session').add(1);
    throw redirectDocument(authLoginUrl);
  }

  const redirectUri = generateCallbackUri(url.origin, 'raoidc');
  const callbackResult = await authService.handleCallback({ requestUrl: url, codeVerifier: Option.getOrThrow(codeVerifier), expectedState: Option.getOrThrow(state), redirectUri }).catch((error: unknown) => {
    // A newer login in another tab, a back navigation, or a double submit replaces the stored state.
    // No authorization code has been exchanged yet, so restarting login is safe.
    if (isAppError(error) && error.errorCode === ErrorCodes.AUTH_OIDC_CALLBACK_STATE_MISMATCH) {
      log.warn('Authentication callback state does not match; restarting login', {
        [ATTR_ERROR_TYPE]: 'authentication_callback_state_mismatch',
        [ATTR_SESSION_ID]: session.id,
      });
      instrumentationService.createCounter('auth.callback.raoidc.requests.state-mismatch').add(1);
      throw redirectDocument(`/auth/login?${new URLSearchParams({ returnto: returnUrl })}`);
    }

    throw error;
  });

  // Only an authenticated outcome may create a CDCP session.
  if (callbackResult.outcome !== 'authenticated') {
    throwAppError('RAOIDC callback did not authenticate a user.', ErrorCodes.AUTH_OIDC_CALLBACK_UNEXPECTED_OUTCOME);
  }

  log.debug('Storing auth tokens and userinfo in session');
  const { idToken, userInfoToken } = callbackResult;
  session.set('idToken', idToken);
  session.set('userInfoToken', userInfoToken);

  log.debug('RAOIDC login successful; redirecting to application');
  const auditService = appContainer.get(TYPES.AuditService);
  auditService.createAudit(AUDIT_EVENT_AUTH_SESSION_CREATED, { userId: idToken.sub });

  return redirectDocument(returnUrl);
}

/**
 * Returns the provider-specific login route for the configured provider. AUTH_PROVIDER=raoidc and mock both use the
 * RAOIDC routes.
 */
function getLoginProviderId(serverConfig: Parameters<typeof usesRaoidc>[0]): 'raoidc' | 'oidc' {
  return usesRaoidc(serverConfig) ? 'raoidc' : 'oidc';
}

/**
 * Handler for /auth/login/oidc requests (iSAMS OIDC connectivity proof)
 */
async function handleOidcLoginRequest({ context }: Pick<Route.LoaderArgs, 'context'>) {
  const { appContainer, session } = context.get(appContext);
  const log = createLogger('auth.$/handleOidcLoginRequest');
  log.debug('Handling OIDC login request');
  const instrumentationService = appContainer.get(TYPES.InstrumentationService);
  instrumentationService.createCounter('auth.login.oidc.requests').add(1);

  const serverConfig = appContainer.get(TYPES.ServerConfig);

  if (serverConfig.AUTH_PROVIDER !== 'oidc') {
    throwAppError('OIDC login requires AUTH_PROVIDER=oidc.', ErrorCodes.PLT_CONFIG_AUTH_PROVIDER_INVALID);
  }

  // The registered redirect URI, not one derived from the request origin, so it matches the provider registration.
  const authService = appContainer.get(TYPES.AuthService);
  const { authUrl, codeVerifier, nonce, state } = await authService.generateSigninRequest(serverConfig.AUTH_OIDC_REDIRECT_URI);

  if (nonce === undefined) {
    throwAppError('OIDC sign-in request has no nonce.', ErrorCodes.PLT_CONFIG_AUTH_PROVIDER_INVALID);
  }

  log.debug('Regenerate session to prevent fixation and wipe prior session data');
  await session.regenerate();

  log.debug('Storing [codeVerifier], [nonce] and [state] in session for future validation');
  session.set('authCodeVerifier', codeVerifier);
  session.set('authNonce', nonce);
  session.set('authState', state);

  log.debug('Redirecting to OIDC sign-in');
  return redirectDocument(authUrl.href);
}

/**
 * Handler for /auth/callback/oidc requests (iSAMS OIDC connectivity proof)
 *
 * Reports verified connectivity only. It never stores tokens or claims, so it cannot create an authenticated CDCP
 * session or grant access to protected routes.
 */
async function handleOidcCallbackRequest({ context, url }: Pick<Route.LoaderArgs, 'context' | 'url'>) {
  const { appContainer, session } = context.get(appContext);
  const log = createLogger('auth.$/handleOidcCallbackRequest');
  log.debug('Handling OIDC callback request');
  const instrumentationService = appContainer.get(TYPES.InstrumentationService);
  instrumentationService.createCounter('auth.callback.oidc.requests').add(1);

  const serverConfig = appContainer.get(TYPES.ServerConfig);

  if (serverConfig.AUTH_PROVIDER !== 'oidc') {
    throwAppError('OIDC callback requires AUTH_PROVIDER=oidc.', ErrorCodes.PLT_CONFIG_AUTH_PROVIDER_INVALID);
  }

  // Removed before validation so a later or failed callback cannot reuse them. This is not atomic: overlapping
  // requests can load the same session copy, and the provider's single-use code is what stops both from succeeding.
  // Atomic consumption is needed once the callback creates a CDCP session (8845).
  const codeVerifier = session.find('authCodeVerifier');
  const nonce = session.find('authNonce');
  const state = session.find('authState');
  session.unset('authCodeVerifier');
  session.unset('authNonce');
  session.unset('authState');

  if (Option.isNone(codeVerifier) || Option.isNone(nonce) || Option.isNone(state)) {
    log.debug('OIDC callback has no sign-in attempt in session', { [ATTR_ERROR_TYPE]: 'authentication_callback_session_missing', [ATTR_SESSION_ID]: session.id });
    instrumentationService.createCounter('auth.callback.oidc.requests.stale-session').add(1);
    throwAppError('OIDC callback has no matching sign-in attempt.', ErrorCodes.AUTH_OIDC_CONNECTIVITY_CALLBACK_INVALID, { httpStatusCode: HttpStatusCodes.BAD_REQUEST, meta: { reason: 'authentication_callback_session_missing' } });
  }

  const authService = appContainer.get(TYPES.AuthService);
  const result = await authService.handleCallback({
    requestUrl: url,
    codeVerifier: codeVerifier.value,
    expectedNonce: nonce.value,
    expectedState: state.value,
    redirectUri: serverConfig.AUTH_OIDC_REDIRECT_URI,
  });

  // The connectivity proof must never be treated as a signed-in user.
  if (result.outcome !== 'connectivity-verified') {
    throwAppError('OIDC callback returned an unexpected outcome.', ErrorCodes.AUTH_OIDC_CALLBACK_UNEXPECTED_OUTCOME);
  }

  instrumentationService.createCounter('auth.callback.oidc.requests.connectivity-verified').add(1);
  return Response.json({ outcome: result.outcome, authenticated: result.authenticated, issuer: result.issuer, verifiedAt: Temporal.Now.instant().toString() }, { headers: { 'Cache-Control': 'no-store' } });
}

/**
 * `/auth/*` is a resource route, so `withAppErrorResponses` leaves its errors alone and React Router would turn an
 * AppError into a 500. Return the AppError's configured status with only its public details instead. A returned
 * response skips `handleError`, so the error is logged and recorded on the active span here. Other errors are rethrown.
 */
async function withOidcErrorResponse(handler: () => Promise<Response>, log: Logger, instrumentationService: InstrumentationService): Promise<Response> {
  try {
    return await handler();
  } catch (error) {
    if (!isAppError(error)) {
      throw error;
    }

    const span = trace.getActiveSpan();

    if (span) {
      recordError(span, error);
    }

    // The single failure log for OIDC requests. The service attaches a bounded reason in meta.reason.
    const reason = typeof error.meta?.reason === 'string' ? error.meta.reason : error.errorCode;
    log[error.httpStatusCode >= 500 ? 'error' : 'warn']('OIDC request failed', { [ATTR_ERROR_TYPE]: reason, correlationId: error.correlationId, errorCode: error.errorCode });
    instrumentationService.createCounter('auth.oidc.requests.failed').add(1);

    return Response.json({ name: error.name, errorCode: error.errorCode, correlationId: error.correlationId }, { status: error.httpStatusCode, headers: { 'Cache-Control': 'no-store' } });
  }
}
