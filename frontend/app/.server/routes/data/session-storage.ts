import { getSessionStorageRegistry } from '~/.server/routes/data/session-storage-registry';
import type { SessionStorages } from '~/.server/routes/data/session-storage-registry';
import type { Session } from '~/.server/web/session';

/**
 * Returns feature session storages bound to `session`.
 *
 * @example
 * const state = await getSessionStorage(session).profileEmailAddressFlow.find();
 */
export function getSessionStorage(session: Session): SessionStorages {
  return getSessionStorageRegistry().forSession(session);
}

/**
 * Extends the session's sliding storage entries. Called when the user extends their session.
 */
export async function touchSessionStorage(sessionId: string): Promise<void> {
  await getSessionStorageRegistry().touch(sessionId);
}

/**
 * Deletes all of the session's storage entries. Called when the Express session is destroyed or regenerated.
 */
export async function deleteSessionStorage(sessionId: string): Promise<void> {
  await getSessionStorageRegistry().delete(sessionId);
}
