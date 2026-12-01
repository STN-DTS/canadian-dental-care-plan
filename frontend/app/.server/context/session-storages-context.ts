import type { RouterContextProvider } from 'react-router';
import { createContext } from 'react-router';

import { getAppContext } from '~/.server/context/app-context';
import { getContext } from '~/.server/middlewares/context-storage';
import { getSessionStorage } from '~/.server/routes/data/session-storage';
import type { SessionStorages } from '~/.server/routes/data/session-storage-registry';

/**
 * React Router context for the current request's session-bound storage views.
 * The value is created lazily and cached on the request context.
 */
export const sessionStoragesContext = createContext<SessionStorages | null>(null);

/**
 * Gets session-bound storage views from the supplied context or current request.
 * Creates and caches the views on the context the first time they are requested.
 *
 * @param context - Optional router context. Defaults to the active request context.
 * @returns Storage views bound to the session in the selected context.
 * @throws If no context is supplied outside an active request, or the selected
 * context does not contain application session data.
 */
export function getSessionStorages(context?: Readonly<RouterContextProvider>): SessionStorages {
  const ctx = context ?? getContext();
  let sessionStorages = ctx.get(sessionStoragesContext);

  if (!sessionStorages) {
    const { session } = getAppContext(context);
    sessionStorages = getSessionStorage(session);
    ctx.set(sessionStoragesContext, sessionStorages);
  }

  return sessionStorages;
}
