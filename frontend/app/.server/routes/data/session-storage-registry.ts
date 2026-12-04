import { ATTR_SESSION_ID } from '@opentelemetry/semantic-conventions/incubating';
import type { Option } from 'effect';
import type { ReadonlyDeep } from 'type-fest';

import { SINGLE_ENTRY_KEY } from '~/.server/data/session-storage';
import type { SessionStorage, SessionStorageOptions } from '~/.server/data/session-storage';
import { SessionStorageImpl } from '~/.server/data/session-storage-impl';
import type { AppealUploadEligibilityDto, ApplicantDto, ClientApplicationDto, ClientEligibilityDto, EvidentiaryDocumentDto, LetterDto, ProgramApplicantDto } from '~/.server/domain/dtos';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { ClientApplicationStorageKey } from '~/.server/routes/data/session-storage-keys';
import type { AppealUploadEligibilityStorageKey, ClientEligibilityStorageKey, DocumentUploadStorageKey, ProtectedApplicationStorageKey, PublicApplicationStorageKey, SessionStorageKey, StatusStorageKey } from '~/.server/routes/data/session-storage-keys';
import type { DocumentUploadState } from '~/.server/routes/helpers/document-upload-route-helpers';
import type { ProtectedApplicationState } from '~/.server/routes/helpers/protected-application-route-helpers';
import type { PublicApplicationState } from '~/.server/routes/helpers/public-application-route-helpers';
import type { StatusState } from '~/.server/routes/helpers/status-route-helpers';
import { getEnv } from '~/.server/utils/env-utils';
import type { ServerEnv } from '~/.server/utils/env-utils';
import type { Session } from '~/.server/web/session';

/** Stable namespace identifiers used in session storage keys. */
export type SessionStorageNamespace = keyof SessionStorageByNamespace;

/**
 * Namespace options used to initialize a registry. Single-entry adapters use
 * `SINGLE_ENTRY_KEY`; keyed adapters must accept their runtime keys.
 */
export type SessionStorageConfigs = Readonly<Record<SessionStorageNamespace, SessionStorageOptions>>;

/**
 * Declares every session storage namespace and its expiry settings.
 *
 * Active multi-step flows use sliding expiration so reads keep them alive.
 * Caches of Power Platform data keep a fixed TTL and are fetched again on a miss.
 * Client applications use the configured cache TTL; other namespaces use the
 * session store's default TTL.
 *
 * @param env - Provides the client application cache TTL in seconds.
 * @returns The options for each session storage namespace.
 */
export function createSessionStorageConfigs(env: Pick<ServerEnv, 'SESSION_STORAGE_CLIENT_APPLICATION_TTL_SECONDS'>): SessionStorageConfigs {
  return {
    APPEAL_UPLOAD_ELIGIBILITY: { storageType: 'fixed' },
    APPLICANT: { storageType: 'fixed', fixedKey: SINGLE_ENTRY_KEY },
    CLIENT_APPLICATION: { storageType: 'fixed', ttlSeconds: env.SESSION_STORAGE_CLIENT_APPLICATION_TTL_SECONDS },
    CLIENT_ELIGIBILITY: { storageType: 'fixed', ttlSeconds: env.SESSION_STORAGE_CLIENT_APPLICATION_TTL_SECONDS },
    DOCUMENT_UPLOAD: { storageType: 'sliding' },
    EVIDENTIARY_DOCUMENTS: { storageType: 'fixed', fixedKey: SINGLE_ENTRY_KEY },
    LETTERS: { storageType: 'fixed', fixedKey: SINGLE_ENTRY_KEY },
    PROFILE_EMAIL_ADDRESS: { storageType: 'sliding', fixedKey: SINGLE_ENTRY_KEY },
    PROGRAM_APPLICANT: { storageType: 'fixed', fixedKey: SINGLE_ENTRY_KEY },
    PROTECTED_APPLICATION: { storageType: 'sliding' },
    PUBLIC_APPLICATION: { storageType: 'sliding' },
    STATUS: { storageType: 'sliding' },
  };
}

/** A session-bound view of a namespace's `current` entry. */
type SingleEntryStorage<T> = {
  /**
   * The unique identifier for the current session.
   */
  readonly sessionId: string;

  find(): Promise<Option.Option<ReadonlyDeep<T>>>;
  set(value: T): Promise<void>;
  delete(): Promise<void>;
};

/** A session-bound view keyed by a required typed {@link SessionStorageKey}. */
type KeyedStorage<T, K extends SessionStorageKey> = {
  /**
   * The unique identifier for the current session.
   */
  readonly sessionId: string;

  find(key: K): Promise<Option.Option<ReadonlyDeep<T>>>;
  set(key: K, value: T): Promise<void>;
  delete(key: K): Promise<void>;
  clear(): Promise<void>;
};

/** A session-bound view whose omitted typed key uses a configured default. */
type OptionalKeyStorage<T, K extends SessionStorageKey> = {
  /**
   * The unique identifier for the current session.
   */
  readonly sessionId: string;

  find(key?: K): Promise<Option.Option<ReadonlyDeep<T>>>;
  set(value: T, key?: K): Promise<void>;
  delete(key?: K): Promise<void>;
};

/**
 * Session-scoped email verification state. The contact context may be omitted;
 * communication-preference edits retain their preference fields for navigation.
 * Contains an email address and verification code; do not log its contents.
 */
export type ProfileEmailAddressFlowState = {
  readonly emailAddress: string;
  readonly verificationCode: string;
  readonly verificationAttempts: number;
} & (
  | {
      readonly context?: 'contact';
      readonly preferredLanguage?: undefined;
      readonly preferredMethodSunLife?: undefined;
      readonly preferredMethodGovernmentOfCanada?: undefined;
    }
  | {
      readonly context: 'communication-preferences';
      readonly preferredLanguage: string;
      readonly preferredMethodSunLife: string;
      readonly preferredMethodGovernmentOfCanada: string;
    }
);

type SessionStorageByNamespace = {
  readonly APPEAL_UPLOAD_ELIGIBILITY: SessionStorage<AppealUploadEligibilityDto | null>;
  readonly APPLICANT: SessionStorage<ApplicantDto>;
  readonly CLIENT_APPLICATION: SessionStorage<ClientApplicationDto>;
  readonly CLIENT_ELIGIBILITY: SessionStorage<ReadonlyArray<ClientEligibilityDto>>;
  readonly DOCUMENT_UPLOAD: SessionStorage<DocumentUploadState>;
  readonly EVIDENTIARY_DOCUMENTS: SessionStorage<ReadonlyArray<EvidentiaryDocumentDto>>;
  readonly LETTERS: SessionStorage<ReadonlyArray<LetterDto>>;
  readonly PROFILE_EMAIL_ADDRESS: SessionStorage<ProfileEmailAddressFlowState>;
  readonly PROGRAM_APPLICANT: SessionStorage<ProgramApplicantDto>;
  readonly PROTECTED_APPLICATION: SessionStorage<ProtectedApplicationState>;
  readonly PUBLIC_APPLICATION: SessionStorage<PublicApplicationState>;
  readonly STATUS: SessionStorage<StatusState>;
};

/**
 * Feature stores bound to one session. Reads return deeply readonly snapshots or
 * `Option.none()` when missing; writes initialize the session before saving.
 *
 * Single-entry stores omit the key, flow stores require one, and client application
 * storage accepts an optional application year that defaults to `default`.
 */
export type SessionStorages = {
  /**
   * The unique identifier for the current session.
   */
  readonly sessionId: string;

  /**
   * The appeal upload eligibility storage for the current session.
   * Stores `null` when no client record exists so negative lookups remain distinct from cache misses.
   */
  readonly appealUploadEligibility: KeyedStorage<AppealUploadEligibilityDto | null, AppealUploadEligibilityStorageKey>;

  /**
   * The applicant storage for the current session.
   */
  readonly applicant: SingleEntryStorage<ApplicantDto>;

  /**
   * The client application storage for the current session.
   */
  readonly clientApplication: OptionalKeyStorage<ClientApplicationDto, ClientApplicationStorageKey>;

  /**
   * The client eligibility storage for the current session.
   */
  readonly clientEligibility: KeyedStorage<ReadonlyArray<ClientEligibilityDto>, ClientEligibilityStorageKey>;

  /**
   * The document upload storage for the current session.
   */
  readonly documentUpload: KeyedStorage<DocumentUploadState, DocumentUploadStorageKey>;

  /**
   * The evidentiary documents storage for the current session.
   */
  readonly evidentiaryDocuments: SingleEntryStorage<ReadonlyArray<EvidentiaryDocumentDto>>;

  /**
   * The letters storage for the current session.
   */
  readonly letters: SingleEntryStorage<ReadonlyArray<LetterDto>>;

  /**
   * The profile email address flow storage for the current session.
   */
  readonly profileEmailAddressFlow: SingleEntryStorage<ProfileEmailAddressFlowState>;

  /**
   * The program applicant storage for the current session.
   */
  readonly programApplicant: SingleEntryStorage<ProgramApplicantDto>;

  /**
   * The protected application storage for the current session.
   */
  readonly protectedApplication: KeyedStorage<ProtectedApplicationState, ProtectedApplicationStorageKey>;

  /**
   * The public application storage for the current session.
   */
  readonly publicApplication: KeyedStorage<PublicApplicationState, PublicApplicationStorageKey>;

  /**
   * The status storage for the current session.
   */
  readonly status: KeyedStorage<StatusState, StatusStorageKey>;
};

/**
 * Binds a namespace view to a session, reading its current ID for each operation.
 * Writes initialize the session so Express can persist it.
 */
class SessionKeyedStorage<T, K extends SessionStorageKey> implements KeyedStorage<T, K> {
  private readonly storage: SessionStorage<T>;
  private readonly session: Session;

  constructor(storage: SessionStorage<T>, session: Session) {
    this.storage = storage;
    this.session = session;
  }

  /**
   * The unique identifier for the current session.
   */
  get sessionId(): string {
    return `${this.session.id}`;
  }

  async find(key: K) {
    return await this.storage.find(this.session.id, key.toStorageKey());
  }

  async set(key: K, value: T) {
    this.session.initialize();
    await this.storage.set(this.session.id, key.toStorageKey(), value);
  }

  async delete(key: K) {
    await this.storage.delete(this.session.id, key.toStorageKey());
  }

  async clear() {
    await this.storage.deleteSession(this.session.id);
  }
}

/** Adapts a single-entry namespace view to the fixed `SINGLE_ENTRY_KEY`. */
class SessionSingleEntryStorage<T> implements SingleEntryStorage<T> {
  private readonly storage: SessionStorage<T>;
  private readonly session: Session;

  constructor(storage: SessionStorage<T>, session: Session) {
    this.storage = storage;
    this.session = session;
  }

  /**
   * The unique identifier for the current session.
   */
  get sessionId(): string {
    return `${this.session.id}`;
  }

  async find() {
    return await this.storage.find(this.session.id, SINGLE_ENTRY_KEY);
  }

  async set(value: T) {
    this.session.initialize();
    await this.storage.set(this.session.id, SINGLE_ENTRY_KEY, value);
  }

  async delete() {
    await this.storage.delete(this.session.id, SINGLE_ENTRY_KEY);
  }
}

/**
 * Adapts the keyed view to an optional typed key. Omitted keys use `defaultKey`.
 */
class SessionOptionalKeyStorage<T, K extends SessionStorageKey> implements OptionalKeyStorage<T, K> {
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
    return `${this.storage.sessionId}`;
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

/**
 * Owns namespace-specific views over the shared session store and binds them
 * to a session on demand. Session-wide operations use the complete namespace map.
 */
export class SessionStorageRegistry {
  private readonly log: Logger;
  private readonly namespaceStorages: SessionStorageByNamespace;

  /**
   * Creates the namespace views without opening a backend connection.
   *
   * @param configs - Per-namespace options compatible with their key strategies.
   */
  constructor(configs: SessionStorageConfigs) {
    this.log = createLogger('express/session/SessionStorageRegistry');
    this.namespaceStorages = {
      APPEAL_UPLOAD_ELIGIBILITY: new SessionStorageImpl<AppealUploadEligibilityDto | null>('APPEAL_UPLOAD_ELIGIBILITY', configs.APPEAL_UPLOAD_ELIGIBILITY),
      APPLICANT: new SessionStorageImpl<ApplicantDto>('APPLICANT', configs.APPLICANT),
      CLIENT_APPLICATION: new SessionStorageImpl<ClientApplicationDto>('CLIENT_APPLICATION', configs.CLIENT_APPLICATION),
      CLIENT_ELIGIBILITY: new SessionStorageImpl<ReadonlyArray<ClientEligibilityDto>>('CLIENT_ELIGIBILITY', configs.CLIENT_ELIGIBILITY),
      DOCUMENT_UPLOAD: new SessionStorageImpl<DocumentUploadState>('DOCUMENT_UPLOAD', configs.DOCUMENT_UPLOAD),
      EVIDENTIARY_DOCUMENTS: new SessionStorageImpl<ReadonlyArray<EvidentiaryDocumentDto>>('EVIDENTIARY_DOCUMENTS', configs.EVIDENTIARY_DOCUMENTS),
      LETTERS: new SessionStorageImpl<ReadonlyArray<LetterDto>>('LETTERS', configs.LETTERS),
      PROFILE_EMAIL_ADDRESS: new SessionStorageImpl<ProfileEmailAddressFlowState>('PROFILE_EMAIL_ADDRESS', configs.PROFILE_EMAIL_ADDRESS),
      PROGRAM_APPLICANT: new SessionStorageImpl<ProgramApplicantDto>('PROGRAM_APPLICANT', configs.PROGRAM_APPLICANT),
      PROTECTED_APPLICATION: new SessionStorageImpl<ProtectedApplicationState>('PROTECTED_APPLICATION', configs.PROTECTED_APPLICATION),
      PUBLIC_APPLICATION: new SessionStorageImpl<PublicApplicationState>('PUBLIC_APPLICATION', configs.PUBLIC_APPLICATION),
      STATUS: new SessionStorageImpl<StatusState>('STATUS', configs.STATUS),
    };
    this.log.debug('Session storage registry created');
  }

  /**
   * Refreshes live entries in sliding namespaces, leaving fixed-TTL caches
   * unchanged. Namespace operations run concurrently.
   *
   * @param sessionId - Session whose entries should be refreshed.
   * @throws If a namespace operation fails; other operations may still complete.
   */
  async touch(sessionId: string): Promise<void> {
    this.log.trace('Touching session storage', { [ATTR_SESSION_ID]: sessionId });
    await Promise.all(Object.values(this.namespaceStorages).map(async (storage) => await storage.touchSession(sessionId)));
    this.log.debug('Session storage touched', { [ATTR_SESSION_ID]: sessionId });
  }

  /**
   * Deletes the session's entries from each namespace concurrently by clearing
   * each namespace's scoped hash.
   *
   * @param sessionId - Session whose entries should be deleted.
   * @throws If a namespace operation fails; completed deletions are not rolled back.
   */
  async delete(sessionId: string): Promise<void> {
    this.log.trace('Deleting session storage', { [ATTR_SESSION_ID]: sessionId });
    await Promise.all(Object.values(this.namespaceStorages).map(async (storage) => await storage.deleteSession(sessionId)));
    this.log.debug('Session storage deleted', { [ATTR_SESSION_ID]: sessionId });
  }

  /**
   * Returns session-bound adapters. Each property access creates an adapter;
   * the adapters share namespace views and read the session's current ID when used.
   *
   * @param session - Session whose entries the adapters access.
   * @returns The session's feature storage views.
   */
  forSession(session: Session): SessionStorages {
    const { namespaceStorages } = this;
    return {
      get sessionId() {
        return `${session.id}`;
      },
      get appealUploadEligibility() {
        return new SessionKeyedStorage<AppealUploadEligibilityDto | null, AppealUploadEligibilityStorageKey>(namespaceStorages.APPEAL_UPLOAD_ELIGIBILITY, session);
      },
      get applicant() {
        return new SessionSingleEntryStorage(namespaceStorages.APPLICANT, session);
      },
      get clientApplication() {
        return new SessionOptionalKeyStorage<ClientApplicationDto, ClientApplicationStorageKey>(namespaceStorages.CLIENT_APPLICATION, session, ClientApplicationStorageKey.default);
      },
      get clientEligibility() {
        return new SessionKeyedStorage<ReadonlyArray<ClientEligibilityDto>, ClientEligibilityStorageKey>(namespaceStorages.CLIENT_ELIGIBILITY, session);
      },
      get documentUpload() {
        return new SessionKeyedStorage<DocumentUploadState, DocumentUploadStorageKey>(namespaceStorages.DOCUMENT_UPLOAD, session);
      },
      get evidentiaryDocuments() {
        return new SessionSingleEntryStorage(namespaceStorages.EVIDENTIARY_DOCUMENTS, session);
      },
      get letters() {
        return new SessionSingleEntryStorage(namespaceStorages.LETTERS, session);
      },
      get profileEmailAddressFlow() {
        return new SessionSingleEntryStorage(namespaceStorages.PROFILE_EMAIL_ADDRESS, session);
      },
      get programApplicant() {
        return new SessionSingleEntryStorage(namespaceStorages.PROGRAM_APPLICANT, session);
      },
      get protectedApplication() {
        return new SessionKeyedStorage<ProtectedApplicationState, ProtectedApplicationStorageKey>(namespaceStorages.PROTECTED_APPLICATION, session);
      },
      get publicApplication() {
        return new SessionKeyedStorage<PublicApplicationState, PublicApplicationStorageKey>(namespaceStorages.PUBLIC_APPLICATION, session);
      },
      get status() {
        return new SessionKeyedStorage<StatusState, StatusStorageKey>(namespaceStorages.STATUS, session);
      },
    };
  }
}

let registry: SessionStorageRegistry | undefined;

/**
 * Returns this module's cached registry, creating it from environment settings
 * on first use rather than at module import.
 *
 * @returns The lazily initialized registry.
 */
export function getSessionStorageRegistry(): SessionStorageRegistry {
  registry ??= new SessionStorageRegistry(createSessionStorageConfigs(getEnv()));
  return registry;
}
