import { redirectDocument } from 'react-router';

import { ATTR_ERROR_TYPE } from '@opentelemetry/semantic-conventions';
import { ATTR_SESSION_ID } from '@opentelemetry/semantic-conventions/incubating';
import { Option, Redacted } from 'effect';

import { AUDIT_EVENT_AUTH_SESSION_CREATED } from '~/.server/audit/audit-event-ids';
import type { AuthUserInfo } from '~/.server/auth/auth-contracts';
import { calculateAuthSessionCeiling } from '~/.server/auth/auth-session-lifecycle';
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
 * Provider-neutral OAuth 2.0 / OIDC callback handler.
 * Gates requests against `authClient.callbackPathname` and delegates identity/session
 * capabilities (`AccountMapperService`, `AuthSessionIndex`, 3-tier ceiling) via DI.
 */
export async function loader({ url }: Route.LoaderArgs) {
  const { appContainer, session } = getAppContext();
  const { AUTH_PROVIDER } = appContainer.get(TYPES.ServerConfig);
  const authClient = appContainer.get(TYPES.AuthClient);

  if (url.pathname !== authClient.callbackPathname) {
    return Response.json(null, { status: 404 });
  }

  const log = createLogger(`auth.callback.${AUTH_PROVIDER}`);
  log.debug('Handling authentication callback request');
  const instrumentationService = appContainer.get(TYPES.InstrumentationService);
  instrumentationService.createCounter(`auth.callback.${AUTH_PROVIDER}.requests`).add(1);

  const codeVerifier = session.find('authCodeVerifier');
  const maxAge = Option.getOrUndefined(session.find('authMaxAge'));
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

  const redirectUri = new URL(authClient.callbackPathname, url.origin).href;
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

  const previousIdToken = session.find('idToken');
  const previousAuthCeilingAt = Option.getOrUndefined(session.find('authCeilingAt'));
  const preserveOriginalId = Option.isSome(previousIdToken) && Boolean(callbackResult.idToken.sub) && previousIdToken.value.sub === callbackResult.idToken.sub;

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

  return redirectDocument(returnUrl);
}
