import { redirectDocument } from 'react-router';

import { ATTR_ERROR_TYPE } from '@opentelemetry/semantic-conventions';
import { ATTR_SESSION_ID } from '@opentelemetry/semantic-conventions/incubating';
import * as z from 'zod';

import type { ExtendAuthSessionResult } from '~/.server/auth/auth-session-refresh-service';
import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import { getSessionStorageId } from '~/.server/data/session-storage';
import { createLogger } from '~/.server/logging';
import { ATTR_CDCP_LOCALE } from '~/.server/logging/log-attributes';
import { csrfMiddleware } from '~/.server/middlewares/csrf';
import { touchSessionStorage } from '~/.server/routes/data/session-storage';
import { getApiSessionRedirectToUrl } from '~/.server/utils/api-session-utils';
import { APP_LOCALES } from '~/utils/locale-utils';
import { hasMismatchedOrigin, isJsonContentType } from '~/utils/request-utils';

import type { Route } from './+types/session';

export const middleware: Route.MiddlewareFunction[] = [csrfMiddleware];

const API_SESSION_ACTIONS = ['end', 'extend'] as const;
export type ApiSessionAction = (typeof API_SESSION_ACTIONS)[number];

const API_SESSION_REDIRECT_TO_OPTIONS = ['cdcp-website', 'cdcp-website-apply', 'cdcp-website-renew', 'cdcp-website-status'] as const;
export type ApiSessionRedirectTo = (typeof API_SESSION_REDIRECT_TO_OPTIONS)[number];

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;

const sessionActionBodySchema = z.object({
  action: z.enum(API_SESSION_ACTIONS),
  locale: z.enum(APP_LOCALES).optional() satisfies z.ZodType<AppLocale | null | undefined>,
  redirectTo: z.enum(API_SESSION_REDIRECT_TO_OPTIONS).optional(),
});

const EXTEND_FAILURE_RESPONSES = {
  reauth_required: {
    body: { status: 'expired', message: 'Session has expired.' },
    status: 401,
    headers: { ...NO_STORE_HEADERS, 'X-Reauth-Required': 'true' },
  },
  expired: {
    body: { status: 'expired', message: 'Session has expired.' },
    status: 401,
    headers: NO_STORE_HEADERS,
  },
  transient_failure: {
    body: { status: 'unavailable', message: 'Session could not be extended.' },
    status: 503,
    headers: NO_STORE_HEADERS,
  },
} as const satisfies Record<Exclude<ExtendAuthSessionResult, 'extended'>, { readonly body: unknown; readonly status: number; readonly headers: HeadersInit }>;

export async function action({ context, request, url }: Route.ActionArgs) {
  const { appContainer, session } = context.get(appContext);
  const securityHandler = appContainer.get(TYPES.SecurityHandler);
  securityHandler.validateRequestMethod({ request, allowedMethods: ['POST'] });

  const log = createLogger('routes/api/session');
  const sessionId = session.id;
  log.debug('Handling server-side session action', { [ATTR_SESSION_ID]: sessionId });

  if (hasMismatchedOrigin(request, url.origin)) {
    log.debug('Untrusted session action origin rejected', { [ATTR_SESSION_ID]: sessionId, [ATTR_ERROR_TYPE]: 'untrusted_request_origin' });
    return new Response('Untrusted request', { status: 403 });
  }

  if (!isJsonContentType(request)) {
    log.debug('Invalid session action content type', { [ATTR_SESSION_ID]: sessionId, [ATTR_ERROR_TYPE]: 'invalid_session_action_content_type' });
    return Response.json({ errors: { body: ['Expected application/json content type.'] } }, { status: 400 });
  }

  let requestBody: unknown;

  try {
    requestBody = await request.json();
  } catch {
    log.debug('Invalid JSON in session action request', { [ATTR_SESSION_ID]: sessionId, [ATTR_ERROR_TYPE]: 'invalid_session_action_json' });
    return Response.json({ errors: { body: ['Invalid JSON request body.'] } }, { status: 400 });
  }

  const parsedBody = sessionActionBodySchema.safeParse(requestBody);

  if (!parsedBody.success) {
    log.debug('Invalid session action request', { [ATTR_SESSION_ID]: sessionId, [ATTR_ERROR_TYPE]: 'invalid_session_action_request' });
    return Response.json({ errors: z.flattenError(parsedBody.error).fieldErrors }, { status: 400 });
  }

  const { action, locale = 'en', redirectTo } = parsedBody.data;

  switch (action) {
    case 'end': {
      log.debug('Ending server-side session', { [ATTR_SESSION_ID]: sessionId, [ATTR_CDCP_LOCALE]: locale });

      await session.destroy();

      if (redirectTo) {
        const redirectToUrl = getApiSessionRedirectToUrl(redirectTo, locale);
        return redirectDocument(redirectToUrl);
      }

      return Response.json({
        status: 'success',
        message: 'Session has been terminated.',
      });
    }

    case 'extend': {
      log.debug('Extending server-side session lifetime', { [ATTR_SESSION_ID]: sessionId });
      const refreshService = appContainer.find(TYPES.AuthSessionRefreshService);

      if (refreshService) {
        const outcome = await refreshService.extendSession(session);

        if (outcome !== 'extended') {
          const { body, status, headers } = EXTEND_FAILURE_RESPONSES[outcome];
          return Response.json(body, { status, headers });
        }
      }

      // Express rolling sessions refresh the session record automatically; refresh separate session-storage entries alongside it.
      await touchSessionStorage(getSessionStorageId(session));

      return Response.json(
        {
          status: 'success',
          message: 'Session extended successfully.',
        },
        { headers: NO_STORE_HEADERS },
      );
    }

    default: {
      throw new Error(`Action '${parsedBody.data.action}' not implemented; sessionId: [${sessionId}]`);
    }
  }
}
