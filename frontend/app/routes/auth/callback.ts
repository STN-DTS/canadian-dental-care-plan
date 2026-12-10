import { redirectDocument } from 'react-router';

import { ATTR_ERROR_TYPE } from '@opentelemetry/semantic-conventions';
import { ATTR_SESSION_ID } from '@opentelemetry/semantic-conventions/incubating';
import { Option, Redacted } from 'effect';

import { AUDIT_EVENT_AUTH_SESSION_CREATED } from '~/.server/audit/audit-event-ids';
import type { AuthUserInfo } from '~/.server/auth/auth-contracts';
import { DEFAULT_ISAMS_SESSION_MAX_LIFETIME_SECONDS } from '~/.server/auth/auth-provider-config-schema';
import { ISAMS_CALLBACK_PATHNAME, RAOIDC_CALLBACK_PATHNAME, buildCallbackUri } from '~/.server/auth/auth-provider-config-utils';
import { calculateIsamsSessionCeiling } from '~/.server/auth/isams-session-lifecycle';
import { TYPES } from '~/.server/constants';
import { getAppContext } from '~/.server/context/app-context';
import { getSessionStorageId } from '~/.server/data/session-storage';
import { createLogger } from '~/.server/logging';
import { ATTR_CDCP_AUTH_MISSING_SESSION_FIELDS } from '~/.server/logging/log-attributes';
import { throwAppError } from '~/.server/utils/error-utils';
import { isSafeReturnUrl } from '~/.server/utils/url-utils';
import { isAppError } from '~/errors/app-error';
import { ErrorCodes } from '~/errors/error-codes';

import type { Route } from './+types/callback';

const defaultReturnUrl = '/';

/**
 * Unified OAuth 2.0 / OIDC callback handler for `/auth/callback` (iSAMS) and legacy `/auth/callback/raoidc` (RAOIDC).
 */
export async function loader({ url }: Route.LoaderArgs) {
  const { appContainer, session } = getAppContext();
  const serverConfig = appContainer.get(TYPES.ServerConfig);
  const { AUTH_PROVIDER } = serverConfig;
  const expectedPath = AUTH_PROVIDER === 'isams' ? ISAMS_CALLBACK_PATHNAME : RAOIDC_CALLBACK_PATHNAME;

  if (url.pathname !== expectedPath) {
    return Response.json(null, { status: 404 });
  }

  const log = createLogger(`auth.callback.${AUTH_PROVIDER}`);
  log.debug('Handling authentication callback request');
  const instrumentationService = appContainer.get(TYPES.InstrumentationService);
  instrumentationService.createCounter(`auth.callback.${AUTH_PROVIDER}.requests`).add(1);

  const codeVerifier = session.find('authCodeVerifier');
  const maxAge = AUTH_PROVIDER === 'isams' ? Option.getOrUndefined(session.find('authMaxAge')) : undefined;
  const nonce = session.find('authNonce');
  const state = session.find('authState');
  const rawReturnUrl = Option.getOrElse(session.find('authReturnUrl'), () => defaultReturnUrl);
  const returnUrl = isSafeReturnUrl(rawReturnUrl) ? rawReturnUrl : defaultReturnUrl;

  const clearHandshakeKeys = () => {
    session.unset('authCodeVerifier');

    if (maxAge !== undefined) {
      session.unset('authMaxAge');
    }

    session.unset('authNonce');
    session.unset('authReturnUrl');
    session.unset('authState');
  };

  if (Option.isNone(codeVerifier) || Option.isNone(nonce) || Option.isNone(state)) {
    clearHandshakeKeys();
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
    instrumentationService.createCounter(`auth.callback.${AUTH_PROVIDER}.requests.stale-session`).add(1);
    throw redirectDocument(authLoginUrl);
  }

  // Consume handshake values only once the callback state matches so mismatched or forged requests
  // cannot wipe an active handshake, while matched attempts remain single-use before token exchange.
  const callbackStates = url.searchParams.getAll('state');

  if (callbackStates.length === 1 && callbackStates[0] === state.value) {
    clearHandshakeKeys();
  }

  const authClient = appContainer.get(TYPES.AuthClient);
  const redirectUri = buildCallbackUri(url.origin, AUTH_PROVIDER);
  const callbackResult = await authClient
    .handleCallback({
      requestUrl: url,
      codeVerifier: codeVerifier.value,
      ...(maxAge !== undefined && { expectedMaxAge: maxAge }),
      expectedNonce: nonce.value,
      expectedState: state.value,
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
        instrumentationService.createCounter(`auth.callback.${AUTH_PROVIDER}.requests.state-mismatch`).add(1);
        throw redirectDocument(`/auth/login?${new URLSearchParams({ returnto: returnUrl })}`);
      }

      throw error;
    });

  if (callbackResult.provider !== AUTH_PROVIDER) {
    throwAppError('Authentication callback returned an unexpected provider outcome.', ErrorCodes.AUTH_OIDC_CALLBACK_UNEXPECTED_OUTCOME);
  }

  let userInfoToken: AuthUserInfo;
  let applicationGuid: string | undefined;
  let ssoCorrelationId: string | undefined;

  if (callbackResult.provider === 'raoidc') {
    userInfoToken = callbackResult.userInfoToken;
  } else {
    ssoCorrelationId = callbackResult.ssoCorrelationId;
    const accountMapperService = appContainer.get(TYPES.AccountMapperService);
    const accountUserInfo = await accountMapperService.getUserInfo({
      accessToken: Redacted.make(callbackResult.accessToken),
      ...(ssoCorrelationId ? { ssoCorrelationId } : {}),
    });

    applicationGuid = accountUserInfo.applicationGuid;
    userInfoToken = {
      sub: callbackResult.idToken.sub,
      sin: Redacted.value(accountUserInfo.sin),
      ...(callbackResult.userInfo.profile.locale ? { locale: callbackResult.userInfo.profile.locale } : {}),
      // Only use ILoA2-proofed verified_claims for birthdate, never self-asserted profile claims.
      ...(callbackResult.hasVerifiedClaims && callbackResult.userInfo.verifiedClaims?.birthdate ? { birthdate: callbackResult.userInfo.verifiedClaims.birthdate } : {}),
    };
  }

  const previousIdToken = session.find('idToken');
  const previousAuthCeilingAt = Option.getOrUndefined(session.find('authCeilingAt'));
  const preserveOriginalId = Option.isSome(previousIdToken) && Boolean(callbackResult.idToken.sub) && previousIdToken.value.sub === callbackResult.idToken.sub;

  let loginTimeMs = 0;
  let ceilingAt = 0;

  if (callbackResult.provider === 'isams') {
    loginTimeMs = Temporal.Now.instant().epochMilliseconds;
    const maxLifetimeSeconds = serverConfig.AUTH_PROVIDER === 'isams' ? serverConfig.AUTH_ISAMS_SESSION_MAX_LIFETIME_SECONDS : DEFAULT_ISAMS_SESSION_MAX_LIFETIME_SECONDS;
    ceilingAt = calculateIsamsSessionCeiling({
      loginTimeMs,
      maxLifetimeSeconds,
      ...(callbackResult.authTime !== undefined && { authTimeMs: callbackResult.authTime }),
      ...(callbackResult.idTokenExpiresAt !== undefined && { idTokenExpiresAtMs: callbackResult.idTokenExpiresAt }),
      preserveOriginalId,
      ...(previousAuthCeilingAt !== undefined && { previousAuthCeilingAtMs: previousAuthCeilingAt }),
    });

    if (ceilingAt <= loginTimeMs) {
      throwAppError('iSAMS authentication session lifetime has already expired.', ErrorCodes.AUTH_OIDC_CONNECTIVITY_TOKEN_RESPONSE_INVALID);
    }
  }

  log.debug('Regenerating session after authentication to rotate session ID and clear prior session data');
  await session.regenerate({ preserveOriginalId });

  log.debug('Storing auth tokens and userinfo in session');
  session.set('idToken', callbackResult.idToken);
  session.set('userInfoToken', userInfoToken);

  if (callbackResult.provider === 'isams') {
    session.set('idTokenRaw', callbackResult.idTokenRaw);
    session.set('accessToken', callbackResult.accessToken);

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

    session.set('authLastActivityAt', loginTimeMs);
    session.set('authCeilingAt', ceilingAt);
    session.set('authSessionIndexTouchedAt', loginTimeMs);

    // Persist the rotated session before indexing it so a concurrent back-channel logout
    // cannot miss an unsaved session and have Express resurrect it on response end.
    await session.save();

    const authSessionIndex = appContainer.get(TYPES.AuthSessionIndex);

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
  }

  log.debug('Authentication successful; redirecting to application');
  const auditService = appContainer.get(TYPES.AuditService);
  auditService.createAudit(AUDIT_EVENT_AUTH_SESSION_CREATED, {
    userId: callbackResult.idToken.sub,
    ...(ssoCorrelationId ? { ssoCorrelationId } : {}),
  });
  instrumentationService.createCounter(`auth.callback.${AUTH_PROVIDER}.requests.authenticated`).add(1);

  return redirectDocument(returnUrl);
}
