import { redirectDocument } from 'react-router';

import { ATTR_ERROR_TYPE } from '@opentelemetry/semantic-conventions';
import { ATTR_SESSION_ID } from '@opentelemetry/semantic-conventions/incubating';
import { Option, Redacted } from 'effect';

import { AUDIT_EVENT_AUTH_SESSION_CREATED } from '~/.server/audit/audit-event-ids';
import { ISAMS_CALLBACK_PATHNAME, buildCallbackUri } from '~/.server/auth/auth-provider-config-utils';
import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import { createLogger } from '~/.server/logging';
import { ATTR_CDCP_AUTH_MISSING_SESSION_FIELDS } from '~/.server/logging/log-attributes';
import { throwAppError } from '~/.server/utils/error-utils';
import { isSafeReturnUrl } from '~/.server/utils/url-utils';
import { HttpStatusCodes } from '~/constants/http-status-codes';
import { isAppError } from '~/errors/app-error';
import { ErrorCodes } from '~/errors/error-codes';

import type { Route } from './+types/callback';

const defaultReturnUrl = '/';

/**
 * Handler for `/auth/callback` (and legacy `/auth/callback/raoidc`) requests. Dispatches to the configured provider.
 */
export async function loader({ context, url }: Route.LoaderArgs) {
  const { appContainer } = context.get(appContext);
  const serverConfig = appContainer.get(TYPES.ServerConfig);

  if (serverConfig.AUTH_PROVIDER === 'isams') {
    return await handleIsamsCallbackRequest({ context, url });
  }

  return await handleRaoidcCallbackRequest({ context, url });
}

/**
 * Handler for RAOIDC callback requests
 */
async function handleRaoidcCallbackRequest({ context, url }: Pick<Route.LoaderArgs, 'context' | 'url'>) {
  const { appContainer, session } = context.get(appContext);
  const log = createLogger('auth.callback/handleRaoidcCallbackRequest');
  log.debug('Handling RAOIDC callback request');
  const instrumentationService = appContainer.get(TYPES.InstrumentationService);
  instrumentationService.createCounter('auth.callback.raoidc.requests').add(1);

  const authClient = appContainer.get(TYPES.AuthClient);
  const codeVerifier = session.find('authCodeVerifier');
  const nonce = session.find('authNonce');
  const rawReturnUrl = Option.getOrElse(session.find('authReturnUrl'), () => defaultReturnUrl);
  const returnUrl = isSafeReturnUrl(rawReturnUrl) ? rawReturnUrl : defaultReturnUrl;
  const state = session.find('authState');

  if (Option.isNone(codeVerifier) || Option.isNone(nonce) || Option.isNone(state)) {
    const missingSessionKeys: string[] = [];

    if (Option.isNone(codeVerifier)) {
      missingSessionKeys.push('authCodeVerifier');
    }

    if (Option.isNone(nonce)) {
      missingSessionKeys.push('authNonce');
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

  const redirectUri = buildCallbackUri(url.origin, 'raoidc');
  const callbackResult = await authClient
    .handleCallback({
      requestUrl: url,
      codeVerifier: Option.getOrThrow(codeVerifier),
      expectedNonce: Option.getOrThrow(nonce),
      expectedState: Option.getOrThrow(state),
      redirectUri,
    })
    .catch((error: unknown) => {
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

  // Only a RAOIDC callback result may create a RAOIDC session here.
  if (callbackResult.provider !== 'raoidc') {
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
 * Handler for iSAMS callback requests
 */
async function handleIsamsCallbackRequest({ context, url }: Pick<Route.LoaderArgs, 'context' | 'url'>) {
  if (url.pathname !== ISAMS_CALLBACK_PATHNAME) {
    return Response.json(null, { status: 404 });
  }

  const { appContainer, session } = context.get(appContext);
  const log = createLogger('auth.callback/handleIsamsCallbackRequest');
  log.debug('Handling iSAMS callback request');
  const instrumentationService = appContainer.get(TYPES.InstrumentationService);
  instrumentationService.createCounter('auth.callback.isams.requests').add(1);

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
    log.debug('iSAMS callback has no sign-in attempt in session', { [ATTR_ERROR_TYPE]: 'authentication_callback_session_missing', [ATTR_SESSION_ID]: session.id });
    instrumentationService.createCounter('auth.callback.isams.requests.stale-session').add(1);
    throwAppError('iSAMS callback has no matching sign-in attempt.', ErrorCodes.AUTH_OIDC_CONNECTIVITY_CALLBACK_INVALID, { httpStatusCode: HttpStatusCodes.BAD_REQUEST, meta: { reason: 'authentication_callback_session_missing' } });
  }

  const authClient = appContainer.get(TYPES.AuthClient);
  const result = await authClient.handleCallback({
    requestUrl: url,
    codeVerifier: codeVerifier.value,
    expectedNonce: nonce.value,
    expectedState: state.value,
    redirectUri: buildCallbackUri(url.origin, 'isams'),
  });

  // The connectivity proof must never be treated as a signed-in user.
  if (result.provider !== 'isams') {
    throwAppError('iSAMS callback returned an unexpected outcome.', ErrorCodes.AUTH_OIDC_CALLBACK_UNEXPECTED_OUTCOME);
  }

  const accountMapperService = appContainer.get(TYPES.AccountMapperService);
  await accountMapperService.getUserInfo({ accessToken: Redacted.make(result.accessToken) });

  instrumentationService.createCounter('auth.callback.isams.requests.authenticated').add(1);
  return Response.json(
    {
      outcome: result.outcome,
      authenticated: false,
      issuer: result.issuer,
      userInfoVerified: result.userInfoVerified,
      hasVerifiedClaims: result.hasVerifiedClaims,
      verifiedAt: Temporal.Now.instant().toString(),
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
