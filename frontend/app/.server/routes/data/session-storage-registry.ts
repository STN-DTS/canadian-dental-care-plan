import { ATTR_SESSION_ID } from '@opentelemetry/semantic-conventions/incubating';
import { inject, injectable } from 'inversify';

import { TYPES } from '~/.server/constants/types-constant';
import { getSessionStorageId } from '~/.server/data/session-storage';
import type { SessionStorage } from '~/.server/data/session-storage';
import { SessionStorageImpl } from '~/.server/data/session-storage-impl';
import type { AppealUploadEligibilityDto, ApplicantDto, ClientApplicationDto, ClientEligibilityDto, EvidentiaryDocumentDto, LetterDto, ProgramApplicantDto } from '~/.server/domain/dtos';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import type { ProfileEmailAddressFlowState } from '~/.server/routes/data/profile-email-address-flow-state';
import { SessionKeyedStorage, SessionOptionalKeyStorage, SessionSingleEntryStorage } from '~/.server/routes/data/session-storage-adapters';
import type { KeyedStorage, OptionalKeyStorage, SessionStorageIdentity, SingleEntryStorage } from '~/.server/routes/data/session-storage-adapters';
import type { SessionStorageConfig } from '~/.server/routes/data/session-storage-config';
import { ClientApplicationStorageKey } from '~/.server/routes/data/session-storage-keys';
import type { AppealUploadEligibilityStorageKey, ClientEligibilityStorageKey, DocumentUploadStorageKey, ProtectedApplicationStorageKey, PublicApplicationStorageKey, StatusStorageKey } from '~/.server/routes/data/session-storage-keys';
import type { DocumentUploadState } from '~/.server/routes/helpers/document-upload-route-helpers';
import type { ProtectedApplicationState } from '~/.server/routes/helpers/protected-application-route-helpers';
import type { PublicApplicationState } from '~/.server/routes/helpers/public-application-route-helpers';
import type { StatusState } from '~/.server/routes/helpers/status-route-helpers';
import type { Session } from '~/.server/web/session';

/**
 * Registry of all session-scoped storages used in the application.
 */
type Storages = {
  readonly appealUploadEligibilityStorage: SessionStorage<AppealUploadEligibilityDto | null>;
  readonly applicantStorage: SessionStorage<ApplicantDto>;
  readonly clientApplicationStorage: SessionStorage<ClientApplicationDto>;
  readonly clientEligibilityStorage: SessionStorage<ReadonlyArray<ClientEligibilityDto>>;
  readonly documentUploadStorage: SessionStorage<DocumentUploadState>;
  readonly evidentiaryDocumentsStorage: SessionStorage<ReadonlyArray<EvidentiaryDocumentDto>>;
  readonly lettersStorage: SessionStorage<ReadonlyArray<LetterDto>>;
  readonly profileEmailAddressStorage: SessionStorage<ProfileEmailAddressFlowState>;
  readonly programApplicantStorage: SessionStorage<ProgramApplicantDto>;
  readonly protectedApplicationStorage: SessionStorage<ProtectedApplicationState>;
  readonly publicApplicationStorage: SessionStorage<PublicApplicationState>;
  readonly statusStorage: SessionStorage<StatusState>;
};

/**
 * Feature stores bound to one session. Reads return deeply readonly snapshots or
 * `Option.none()` when missing; writes initialize the session before saving.
 *
 * Single-entry stores omit the key, flow stores require one, and client application
 * storage accepts an optional application year that defaults to `default`.
 */
export type SessionStorages = SessionStorageIdentity & {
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
 * Owns namespace-specific views over the shared session store and binds them
 * to a session on demand. Session-wide operations use the complete namespace map.
 */
@injectable()
export class SessionStorageRegistry {
  private readonly log: Logger;
  private readonly storages: Storages;

  /**
   * Creates the namespace views without opening a backend connection.
   *
   * @param sessionStorageConfig - Per-namespace options compatible with their key strategies.
   */
  constructor(@inject(TYPES.SessionStorageConfig) sessionStorageConfig: SessionStorageConfig) {
    this.log = createLogger('express/session/SessionStorageRegistry');
    this.storages = {
      appealUploadEligibilityStorage: new SessionStorageImpl<AppealUploadEligibilityDto | null>('APPEAL_UPLOAD_ELIGIBILITY', sessionStorageConfig.appealUploadEligibility),
      applicantStorage: new SessionStorageImpl<ApplicantDto>('APPLICANT', sessionStorageConfig.applicant),
      clientApplicationStorage: new SessionStorageImpl<ClientApplicationDto>('CLIENT_APPLICATION', sessionStorageConfig.clientApplication),
      clientEligibilityStorage: new SessionStorageImpl<ReadonlyArray<ClientEligibilityDto>>('CLIENT_ELIGIBILITY', sessionStorageConfig.clientEligibility),
      documentUploadStorage: new SessionStorageImpl<DocumentUploadState>('DOCUMENT_UPLOAD', sessionStorageConfig.documentUpload),
      evidentiaryDocumentsStorage: new SessionStorageImpl<ReadonlyArray<EvidentiaryDocumentDto>>('EVIDENTIARY_DOCUMENTS', sessionStorageConfig.evidentiaryDocuments),
      lettersStorage: new SessionStorageImpl<ReadonlyArray<LetterDto>>('LETTERS', sessionStorageConfig.letters),
      profileEmailAddressStorage: new SessionStorageImpl<ProfileEmailAddressFlowState>('PROFILE_EMAIL_ADDRESS', sessionStorageConfig.profileEmailAddressFlow),
      programApplicantStorage: new SessionStorageImpl<ProgramApplicantDto>('PROGRAM_APPLICANT', sessionStorageConfig.programApplicant),
      protectedApplicationStorage: new SessionStorageImpl<ProtectedApplicationState>('PROTECTED_APPLICATION', sessionStorageConfig.protectedApplication),
      publicApplicationStorage: new SessionStorageImpl<PublicApplicationState>('PUBLIC_APPLICATION', sessionStorageConfig.publicApplication),
      statusStorage: new SessionStorageImpl<StatusState>('STATUS', sessionStorageConfig.status),
    };
    this.log.debug('Session storage registry created');
  }

  /**
   * Refreshes live entries in sliding namespaces, leaving fixed-TTL caches
   * unchanged. Namespace operations run concurrently.
   *
   * @param session - Session whose entries should be refreshed.
   * @throws If a namespace operation fails; other operations may still complete.
   */
  async touch(session: Session): Promise<void> {
    const storageId = getSessionStorageId(session);
    this.log.trace('Touching session storage', { [ATTR_SESSION_ID]: storageId });
    await Promise.all(Object.values(this.storages).map(async (storage) => await storage.touchSession(storageId)));
    this.log.debug('Session storage touched', { [ATTR_SESSION_ID]: storageId });
  }

  /**
   * Deletes the session's entries from each namespace concurrently by clearing
   * each namespace's scoped hash.
   *
   * @param session - Session whose entries should be deleted.
   * @throws If a namespace operation fails; completed deletions are not rolled back.
   */
  async delete(session: Session): Promise<void> {
    const storageId = getSessionStorageId(session);
    this.log.trace('Deleting session storage', { [ATTR_SESSION_ID]: storageId });
    await Promise.all(Object.values(this.storages).map(async (storage) => await storage.deleteSession(storageId)));
    this.log.debug('Session storage deleted', { [ATTR_SESSION_ID]: storageId });
  }

  /**
   * Returns session-bound adapters. Each property access creates an adapter;
   * the adapters share namespace views and read the session's current ID when used.
   *
   * @param session - Session whose entries the adapters access.
   * @returns The session's feature storage views.
   */
  forSession(session: Session): SessionStorages {
    const { storages: namespaceStorages } = this;
    return {
      get sessionId() {
        return session.id;
      },
      get storageId() {
        return getSessionStorageId(session);
      },
      get appealUploadEligibility() {
        return new SessionKeyedStorage<AppealUploadEligibilityDto | null, AppealUploadEligibilityStorageKey>(namespaceStorages.appealUploadEligibilityStorage, session);
      },
      get applicant() {
        return new SessionSingleEntryStorage(namespaceStorages.applicantStorage, session);
      },
      get clientApplication() {
        return new SessionOptionalKeyStorage<ClientApplicationDto, ClientApplicationStorageKey>(namespaceStorages.clientApplicationStorage, session, ClientApplicationStorageKey.default);
      },
      get clientEligibility() {
        return new SessionKeyedStorage<ReadonlyArray<ClientEligibilityDto>, ClientEligibilityStorageKey>(namespaceStorages.clientEligibilityStorage, session);
      },
      get documentUpload() {
        return new SessionKeyedStorage<DocumentUploadState, DocumentUploadStorageKey>(namespaceStorages.documentUploadStorage, session);
      },
      get evidentiaryDocuments() {
        return new SessionSingleEntryStorage(namespaceStorages.evidentiaryDocumentsStorage, session);
      },
      get letters() {
        return new SessionSingleEntryStorage(namespaceStorages.lettersStorage, session);
      },
      get profileEmailAddressFlow() {
        return new SessionSingleEntryStorage(namespaceStorages.profileEmailAddressStorage, session);
      },
      get programApplicant() {
        return new SessionSingleEntryStorage(namespaceStorages.programApplicantStorage, session);
      },
      get protectedApplication() {
        return new SessionKeyedStorage<ProtectedApplicationState, ProtectedApplicationStorageKey>(namespaceStorages.protectedApplicationStorage, session);
      },
      get publicApplication() {
        return new SessionKeyedStorage<PublicApplicationState, PublicApplicationStorageKey>(namespaceStorages.publicApplicationStorage, session);
      },
      get status() {
        return new SessionKeyedStorage<StatusState, StatusStorageKey>(namespaceStorages.statusStorage, session);
      },
    };
  }
}
