import { redirectDocument } from 'react-router';

import { ATTR_ERROR_TYPE, ERROR_TYPE_VALUE_OTHER } from '@opentelemetry/semantic-conventions';
import { ATTR_SESSION_ID } from '@opentelemetry/semantic-conventions/incubating';
import { Option } from 'effect';

import { AUDIT_EVENT_AUTH_SESSION_DESTROYED } from '~/.server/audit/audit-event-ids';
import type { GenerateSignoutRequestArgs } from '~/.server/auth/auth-client';
import { TYPES } from '~/.server/constants';
import { getAppContext } from '~/.server/context/app-context';
import { createLogger } from '~/.server/logging';
import { isAppError } from '~/errors/app-error';

import type { Route } from './+types/logout';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;

function getSafeErrorType(error: unknown): string {
  return isAppError(error) && typeof error.meta?.reason === 'string' && /^[A-Za-z0-9_]+$/.test(error.meta.reason) ? error.meta.reason : ERROR_TYPE_VALUE_OTHER;
}

/**
 * Handler for `/auth/logout` requests.
 */
export async function loader({ url }: Route.LoaderArgs) {
  const { appContainer, session } = getAppContext();
  const log = createLogger('auth.logout');
  log.debug('Handling logout request');
  const instrumentationService = appContainer.get(TYPES.InstrumentationService);
  instrumentationService.createCounter('auth.logout.requests').add(1);

  const { AUTH_PROVIDER, AUTH_RASCL_LOGOUT_URL } = appContainer.get(TYPES.ServerConfig);

  if (!session.has('idToken')) {
    log.debug('User has not authenticated; bypassing provider logout and redirecting to fallback logout URL');
    instrumentationService.createCounter('auth.logout.requests.unauthenticated').add(1);
    throw redirectDocument(AUTH_RASCL_LOGOUT_URL, { headers: NO_STORE_HEADERS });
  }

  const idToken = session.get('idToken');
  const idTokenRaw = Option.getOrUndefined(session.find('idTokenRaw'));
  const sessionId = session.id;
  const detectedLocale = url.searchParams.get('locale');
  const locale: AppLocale = detectedLocale === 'fr' ? 'fr' : 'en';

  log.debug('Destroying application session before provider logout', { [ATTR_SESSION_ID]: sessionId });
  await session.destroy();

  const auditService = appContainer.get(TYPES.AuditService);
  auditService.createAudit(AUDIT_EVENT_AUTH_SESSION_DESTROYED, { userId: idToken.sub });

  const authClient = appContainer.get(TYPES.AuthClient);
  const signoutArgs: GenerateSignoutRequestArgs = AUTH_PROVIDER === 'raoidc' ? { provider: 'raoidc', sessionId: idToken.sid ?? '', locale } : { provider: 'isams', ...(idTokenRaw ? { idTokenRaw } : {}), locale };

  try {
    const signoutUrl = await authClient.generateSignoutRequest(signoutArgs);
    return redirectDocument(signoutUrl, { headers: NO_STORE_HEADERS });
  } catch (error) {
    log.warn('Provider sign-out request generation failed; redirecting to fallback logout URL', {
      [ATTR_ERROR_TYPE]: getSafeErrorType(error),
      [ATTR_SESSION_ID]: sessionId,
    });
    instrumentationService.createCounter(`auth.logout.${AUTH_PROVIDER}.requests.fallback`).add(1);
    return redirectDocument(AUTH_RASCL_LOGOUT_URL, { headers: NO_STORE_HEADERS });
  }
}
