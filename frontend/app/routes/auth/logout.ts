import { redirectDocument } from 'react-router';

import { ATTR_SESSION_ID } from '@opentelemetry/semantic-conventions/incubating';

import { AUDIT_EVENT_AUTH_SESSION_DESTROYED } from '~/.server/audit/audit-event-ids';
import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import { createLogger } from '~/.server/logging';

import type { Route } from './+types/logout';

/**
 * Handler for `/auth/logout` requests.
 */
export async function loader({ context, url }: Route.LoaderArgs) {
  const { appContainer, session } = context.get(appContext);
  const log = createLogger('auth.logout');
  log.debug('Handling logout request');
  const instrumentationService = appContainer.get(TYPES.InstrumentationService);
  instrumentationService.createCounter('auth.logout.requests').add(1);

  const { AUTH_RASCL_LOGOUT_URL } = appContainer.get(TYPES.ServerConfig);

  if (!session.has('idToken')) {
    log.debug('User has not authenticated; bypassing provider logout and redirecting to RASCL logout');
    instrumentationService.createCounter('auth.logout.requests.unauthenticated').add(1);
    throw redirectDocument(AUTH_RASCL_LOGOUT_URL);
  }

  const idToken = session.get('idToken');
  const detectedLocale = url.searchParams.get('locale');
  const locale: AppLocale = detectedLocale === 'fr' ? 'fr' : 'en';

  const authClient = appContainer.get(TYPES.AuthClient);
  const signoutUrl = authClient.generateSignoutRequest({ sessionId: idToken.sid ?? '', locale });

  log.debug('Destroying application session before provider logout', { [ATTR_SESSION_ID]: session.id });
  const auditService = appContainer.get(TYPES.AuditService);
  auditService.createAudit(AUDIT_EVENT_AUTH_SESSION_DESTROYED, { userId: idToken.sub });

  await session.destroy();
  return redirectDocument(signoutUrl);
}
