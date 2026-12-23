import { Option } from 'effect';

import { TYPES } from '~/.server/constants/types-constant';
import { getAppContext } from '~/.server/context/app-context';
import { findContext } from '~/.server/middlewares/context-storage';
import { SessionStorageConfig } from '~/.server/routes/data/session-storage-config';
import { SessionStorageRegistry } from '~/.server/routes/data/session-storage-registry';
import type { SessionStorages } from '~/.server/routes/data/session-storage-registry';
import { getEnv } from '~/.server/utils/env-utils';
import type { Session } from '~/.server/web/session';

/**
 * Resolves the {@link SessionStorageRegistry} singleton from the active request
 * context's DI container, falling back to a fresh instance over the shared
 * session store when called synchronously outside a React Router request context.
 *
 * @returns The session storage registry instance.
 */
function getSessionRegistry(): SessionStorageRegistry {
  const ctx = Option.getOrUndefined(findContext());

  if (ctx) {
    return getAppContext(ctx).appContainer.get(TYPES.SessionStorageRegistry);
  }

  return new SessionStorageRegistry(new SessionStorageConfig(getEnv()));
}

/**
 * Resolves the {@link SessionStorageRegistry} singleton from the active request
 * context's DI container, falling back to the root DI container when called
 * outside a React Router request (for example, Express session teardown).
 *
 * @returns The session storage registry singleton.
 */
async function resolveSessionRegistry(): Promise<SessionStorageRegistry> {
  const ctx = Option.getOrUndefined(findContext());

  if (ctx) {
    return getAppContext(ctx).appContainer.get(TYPES.SessionStorageRegistry);
  }

  const { appContainer } = await import('~/.server/app-container');
  return appContainer().get(TYPES.SessionStorageRegistry);
}

/**
 * Returns the current request context's session.
 *
 * @returns The current request context's session.
 */
function getContextSession(): Session {
  return getAppContext().session;
}

/**
 * Returns feature session storages bound to `session`, or to the current
 * request context's session when omitted.
 *
 * @param session - Optional session to bind. Defaults to the current request context's session.
 * @returns Session-bound storage views for every feature namespace.
 * @example
 * const state = await getSessionStorage(session).profileEmailAddressFlow.find();
 */
export function getSessionStorage(session?: Session): SessionStorages {
  return getSessionRegistry().forSession(session ?? getContextSession());
}

/**
 * Extends the session's sliding storage entries. Called when the user extends their session.
 *
 * @param session - Optional session whose sliding entries should be refreshed. Defaults to the current request context's session.
 */
export async function touchSessionStorage(session?: Session): Promise<void> {
  const registry = await resolveSessionRegistry();
  await registry.touch(session ?? getContextSession());
}

/**
 * Deletes all of the session's storage entries. Called when the Express session is destroyed or regenerated.
 *
 * @param session - Optional session whose storage entries should be deleted. Defaults to the current request context's session.
 */
export async function deleteSessionStorage(session?: Session): Promise<void> {
  const registry = await resolveSessionRegistry();
  await registry.delete(session ?? getContextSession());
}
