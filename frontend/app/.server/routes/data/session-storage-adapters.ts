import type { Option } from 'effect';
import type { ReadonlyDeep } from 'type-fest';

import { SINGLE_ENTRY_KEY, getSessionStorageId } from '~/.server/data/session-storage';
import type { SessionStorage } from '~/.server/data/session-storage';
import type { SessionStorageKey } from '~/.server/routes/data/session-storage-keys';
import type { Session } from '~/.server/web/session';

/**
 * Common identifiers exposed by session-bound storage views.
 */
export type SessionStorageIdentity = {
  /**
   * The unique identifier for the current session.
   */
  readonly sessionId: string;

  /**
   * The unique identifier for the backing session storage.
   */
  readonly storageId: string;
};

/** A session-bound view of a namespace's `current` entry. */
export type SingleEntryStorage<T> = SessionStorageIdentity & {
  find(): Promise<Option.Option<ReadonlyDeep<T>>>;
  set(value: T): Promise<void>;
  delete(): Promise<void>;
};

/** A session-bound view keyed by a required typed {@link SessionStorageKey}. */
export type KeyedStorage<T, K extends SessionStorageKey> = SessionStorageIdentity & {
  find(key: K): Promise<Option.Option<ReadonlyDeep<T>>>;
  set(key: K, value: T): Promise<void>;
  delete(key: K): Promise<void>;
  clear(): Promise<void>;
};

/** A session-bound view whose omitted typed key uses a configured default. */
export type OptionalKeyStorage<T, K extends SessionStorageKey> = SessionStorageIdentity & {
  find(key?: K): Promise<Option.Option<ReadonlyDeep<T>>>;
  set(value: T, key?: K): Promise<void>;
  delete(key?: K): Promise<void>;
};

/**
 * Base class for session-bound storage views, reading the current session and
 * storage IDs lazily on each access.
 */
abstract class BaseSessionStorage<T> implements SessionStorageIdentity {
  protected readonly storage: SessionStorage<T>;
  protected readonly session: Session;

  constructor(storage: SessionStorage<T>, session: Session) {
    this.storage = storage;
    this.session = session;
  }

  /**
   * The unique identifier for the current session.
   */
  get sessionId(): string {
    return this.session.id;
  }

  /**
   * The unique identifier for the backing session storage.
   */
  get storageId(): string {
    return getSessionStorageId(this.session);
  }
}

/**
 * Binds a namespace view to a session, reading its current storage ID for each operation.
 * Writes initialize the session so Express can persist it.
 */
export class SessionKeyedStorage<T, K extends SessionStorageKey> extends BaseSessionStorage<T> implements KeyedStorage<T, K> {
  async find(key: K) {
    return await this.storage.find(this.storageId, key.toStorageKey());
  }

  async set(key: K, value: T) {
    this.session.initialize();
    await this.storage.set(this.storageId, key.toStorageKey(), value);
  }

  async delete(key: K) {
    await this.storage.delete(this.storageId, key.toStorageKey());
  }

  async clear() {
    await this.storage.deleteSession(this.storageId);
  }
}

/** Adapts a single-entry namespace view to the fixed `SINGLE_ENTRY_KEY`. */
export class SessionSingleEntryStorage<T> extends BaseSessionStorage<T> implements SingleEntryStorage<T> {
  async find() {
    return await this.storage.find(this.storageId, SINGLE_ENTRY_KEY);
  }

  async set(value: T) {
    this.session.initialize();
    await this.storage.set(this.storageId, SINGLE_ENTRY_KEY, value);
  }

  async delete() {
    await this.storage.delete(this.storageId, SINGLE_ENTRY_KEY);
  }
}

/**
 * Adapts the keyed view to an optional typed key. Omitted keys use `defaultKey`.
 */
export class SessionOptionalKeyStorage<T, K extends SessionStorageKey> implements OptionalKeyStorage<T, K> {
  private readonly storage: SessionKeyedStorage<T, K>;
  private readonly defaultKey: K;

  constructor(storage: SessionStorage<T>, session: Session, defaultKey: K) {
    this.storage = new SessionKeyedStorage(storage, session);
    this.defaultKey = defaultKey;
  }

  /**
   * The unique identifier for the current session.
   */
  get sessionId(): string {
    return this.storage.sessionId;
  }

  /**
   * The unique identifier for the backing session storage.
   */
  get storageId(): string {
    return this.storage.storageId;
  }

  async find(key?: K) {
    return await this.storage.find(key ?? this.defaultKey);
  }

  async set(value: T, key?: K) {
    await this.storage.set(key ?? this.defaultKey, value);
  }

  async delete(key?: K) {
    await this.storage.delete(key ?? this.defaultKey);
  }
}
