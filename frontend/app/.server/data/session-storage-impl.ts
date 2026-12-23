import { ATTR_SESSION_ID } from '@opentelemetry/semantic-conventions/incubating';
import { Option } from 'effect';
import type { ReadonlyDeep } from 'type-fest';

import { normalizeCacheIdentifier } from '~/.server/caching/cache';
import { calculateSessionTtlSeconds } from '~/.server/data/session-storage';
import type { SessionStorage, SessionStorageOptions } from '~/.server/data/session-storage';
import type { JsonValue, Store } from '~/.server/data/store/store';
import { createStore } from '~/.server/data/store/store-factory';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { ATTR_CDCP_SESSION_KEY, ATTR_CDCP_SESSION_KEY_EXISTS } from '~/.server/logging/log-attributes';
import { getEnv } from '~/.server/utils/env-utils';
import { throwAppError } from '~/.server/utils/error-utils';
import { singleton } from '~/.server/utils/instance-registry';
import { isAppError } from '~/errors/app-error';
import { ErrorCodes } from '~/errors/error-codes';

const SESSION_STATE_SEGMENT = 'STATE';

function normalizeSessionNamespace(namespace: string): string {
  const normalized = normalizeCacheIdentifier(namespace);

  if (namespace.includes(':') || !/^[A-Z][A-Z0-9_]*$/.test(normalized)) {
    throw new Error('Session storage namespaces must normalize to uppercase identifiers without namespace separators.');
  }

  return normalized;
}

function getSessionStore(): Store<JsonValue> {
  return singleton('sessionStore', () => {
    const { SESSION_EXPIRES_SECONDS, SESSION_KEY_PREFIX, SESSION_STORAGE_MEMORY_MAX_SIZE, SESSION_STORAGE_TTL_OFFSET_SECONDS, SESSION_STORAGE_TYPE } = getEnv();
    const baseNamespace = SESSION_KEY_PREFIX.replace(/:+$/, '') || 'SESSION';
    const ttlSeconds = calculateSessionTtlSeconds(SESSION_EXPIRES_SECONDS, SESSION_STORAGE_TTL_OFFSET_SECONDS);
    return createStore<JsonValue>(
      baseNamespace,
      SESSION_STORAGE_TYPE === 'redis' //
        ? { backend: 'redis', ttlSeconds }
        : { backend: 'memory', ttlSeconds, maxSize: SESSION_STORAGE_MEMORY_MAX_SIZE },
    );
  });
}

/**
 * A lazy, session-scoped storage view for `namespace` backed by a scoped child of the shared
 * store under `SESSION_KEY_PREFIX`. Each namespace and session is one hash at
 * `SESSION:<sid>:STATE:<namespace>` whose fields are the entry keys.
 *
 * Every field has its own TTL (Redis 8.0+ hash-field expiry), so entries in the same
 * namespace expire independently. `touchSession()` refreshes the live entries and
 * `deleteSession()` clears the scoped hash, without a separate key list or a scan.
 *
 * Construction validates the namespace; environment settings and the underlying
 * store are resolved on first operation.
 */
export class SessionStorageImpl<T> implements SessionStorage<T> {
  private readonly normalizedNamespace: string;
  private readonly log: Logger;
  private readonly ttlSeconds: number | undefined;
  private readonly storageType: SessionStorageOptions['storageType'];
  private readonly fixedKey: string | undefined;

  constructor(namespace: string, options: SessionStorageOptions = { storageType: 'sliding' }) {
    this.normalizedNamespace = normalizeSessionNamespace(namespace);
    this.log = createLogger(`session-storage:${this.normalizedNamespace}`);
    this.storageType = options.storageType;
    this.ttlSeconds = options.storageType === 'sliding' ? undefined : options.ttlSeconds;
    this.fixedKey = options.fixedKey;
  }

  private getStore(sessionId: string): Store<JsonValue> {
    return getSessionStore().scope(`${encodeURIComponent(sessionId)}:${SESSION_STATE_SEGMENT}:${encodeURIComponent(this.normalizedNamespace)}`);
  }

  private async runStoreOperation<R>(operation: string, fn: () => Promise<R>): Promise<R> {
    try {
      return await fn();
    } catch (error) {
      if (isAppError(error)) {
        throw error;
      }

      throwAppError(`Session storage ${operation} failed for namespace "${this.normalizedNamespace}".`, ErrorCodes.PLT_SESS_STORAGE_OPERATION_FAILED, {
        cause: error,
      });
    }
  }

  async find(sessionId: string, key: string): Promise<Option.Option<ReadonlyDeep<T>>> {
    const entry = await this.runStoreOperation('find', async () => {
      const store = this.getStore(sessionId);
      return this.storageType === 'sliding' ? await store.find(key, { extendTtl: true }) : await store.find(key);
    });

    this.log.trace(this.storageType === 'sliding' ? 'Session storage entry read with sliding TTL' : 'Session storage entry read', {
      [ATTR_SESSION_ID]: sessionId,
      [ATTR_CDCP_SESSION_KEY]: key,
      [ATTR_CDCP_SESSION_KEY_EXISTS]: Option.isSome(entry),
    });
    return Option.map(entry, (value) => value as ReadonlyDeep<T>);
  }

  async set(sessionId: string, key: string, value: T | ReadonlyDeep<T>): Promise<void> {
    if (this.fixedKey !== undefined && key !== this.fixedKey) {
      throw new Error(`Session storage namespace "${this.normalizedNamespace}" only accepts the key "${this.fixedKey}".`);
    }

    await this.runStoreOperation('set', async () => {
      await this.getStore(sessionId).set({ key, value: value as JsonValue, ttlSeconds: this.ttlSeconds });
    });
    this.log.trace('Session storage entry written', { [ATTR_SESSION_ID]: sessionId, [ATTR_CDCP_SESSION_KEY]: key });
  }

  async delete(sessionId: string, key: string): Promise<void> {
    await this.runStoreOperation('delete', async () => {
      await this.getStore(sessionId).delete(key);
    });
    this.log.trace('Session storage entry deleted', { [ATTR_SESSION_ID]: sessionId, [ATTR_CDCP_SESSION_KEY]: key });
  }

  async touchSession(sessionId: string): Promise<void> {
    if (this.storageType !== 'sliding') {
      this.log.trace('Session storage touch skipped; namespace has a fixed TTL', { [ATTR_SESSION_ID]: sessionId });
      return;
    }

    const touched = await this.runStoreOperation('touch', async () => {
      const store = this.getStore(sessionId);
      return this.fixedKey === undefined ? (await store.touchAll()) > 0 : await store.touch({ key: this.fixedKey });
    });

    if (!touched) {
      this.log.debug('Session storage touch skipped; no entries for session', { [ATTR_SESSION_ID]: sessionId });
      return;
    }

    this.log.debug('Session storage entries touched', { [ATTR_SESSION_ID]: sessionId });
  }

  async deleteSession(sessionId: string): Promise<void> {
    await this.runStoreOperation('deleteSession', async () => {
      await this.getStore(sessionId).clear();
    });
    this.log.debug('Session storage entries deleted for session', { [ATTR_SESSION_ID]: sessionId });
  }
}
