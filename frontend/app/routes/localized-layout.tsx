import { Outlet, data, isRouteErrorResponse } from 'react-router';

import { ATTR_ERROR_TYPE } from '@opentelemetry/semantic-conventions';
import { AuthenticityTokenProvider } from 'remix-utils/csrf/react';

import { getCsrfToken } from '~/.server/context/csrf-token-context';
import { createLogger } from '~/.server/logging';
import { csrfMiddleware } from '~/.server/middlewares/csrf';
import { csrfTokenMiddleware } from '~/.server/middlewares/csrf-token';
import { BilingualNotFoundError, BilingualServerError, NotFoundError, ServerError } from '~/components/layouts/public-layout';
import { isAppLocale } from '~/utils/locale-utils';

import type { Route } from './+types/localized-layout';

const log = createLogger('localized-layout');

/**
 * Validates the locale route parameter before localized middleware and routes run.
 * Invalid or missing locales receive a bilingual 404 response.
 */
const appLocaleMiddleware: Route.MiddlewareFunction = async ({ params }, next) => {
  if (!isAppLocale(params.lang)) {
    log.debug('Unsupported application locale requested', { [ATTR_ERROR_TYPE]: 'unsupported_locale' });
    throw data(null, { status: 404 });
  }

  return await next();
};

export const middleware: Route.MiddlewareFunction[] = [appLocaleMiddleware, csrfMiddleware, csrfTokenMiddleware];

export function loader({ context }: Route.LoaderArgs) {
  return {
    csrfToken: getCsrfToken(context),
  };
}

export default function LocalizedLayout({ loaderData }: Route.ComponentProps) {
  const { csrfToken } = loaderData;

  return (
    <AuthenticityTokenProvider token={csrfToken}>
      <Outlet />
    </AuthenticityTokenProvider>
  );
}

export function ErrorBoundary({ error, params }: Route.ErrorBoundaryProps) {
  const lang = params.lang;

  if (isRouteErrorResponse(error) && error.status === 404) {
    return isAppLocale(lang) ? <NotFoundError error={error} /> : <BilingualNotFoundError error={error} />;
  }

  return isAppLocale(lang) ? <ServerError error={error} /> : <BilingualServerError error={error} />;
}
