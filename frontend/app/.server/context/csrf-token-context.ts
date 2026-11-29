import { createContext } from 'react-router';
import type { RouterContextProvider } from 'react-router';

import { getContext } from '~/.server/middlewares/context-storage';

/**
 * React Router context populated with the CSRF token by `csrfTokenMiddleware`.
 */
export const csrfTokenContext = createContext<string>();

/**
 * Gets the CSRF token from the provided router context or current request context.
 *
 * @param context - Optional router context provider. Defaults to current request context.
 * @returns The CSRF token populated by `csrfTokenMiddleware`.
 */
export function getCsrfToken(context?: Readonly<RouterContextProvider>): string {
  const ctx = context ?? getContext();
  return ctx.get(csrfTokenContext);
}
