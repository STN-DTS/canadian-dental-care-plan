import type { MiddlewareFunction } from 'react-router';

import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import { createUserContext, userContext } from '~/.server/context/user-context';

/**
 * Validates the session and adds authenticated user details to request context.
 * Invalid sessions are redirected by `SecurityHandler.validateAuthSession` before protected
 * route middleware, loaders, or actions run.
 */
export const authMiddleware: MiddlewareFunction<Response> = async ({ context, url }, next) => {
  const { appContainer, session } = context.get(appContext);
  const securityHandler = appContainer.get(TYPES.SecurityHandler);
  await securityHandler.validateAuthSession({ requestUrl: url, session });

  context.set(userContext, createUserContext(session));

  return await next();
};
