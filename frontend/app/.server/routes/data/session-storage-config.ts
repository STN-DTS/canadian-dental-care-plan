import { inject, injectable } from 'inversify';

import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants/types-constant';
import { SINGLE_ENTRY_KEY } from '~/.server/data/session-storage';
import type { FixedSessionStorageOptions, SlidingSessionStorageOptions } from '~/.server/data/session-storage';

export type SessionStorageConfigEnv = Pick<
  ServerConfig,
  | 'SESSION_STORAGE_CACHE_TTL_SECONDS'
  | 'SESSION_STORAGE_APPEAL_UPLOAD_ELIGIBILITY_TTL_SECONDS'
  | 'SESSION_STORAGE_APPLICANT_TTL_SECONDS'
  | 'SESSION_STORAGE_CLIENT_APPLICATION_TTL_SECONDS'
  | 'SESSION_STORAGE_CLIENT_ELIGIBILITY_TTL_SECONDS'
  | 'SESSION_STORAGE_EVIDENTIARY_DOCUMENTS_TTL_SECONDS'
  | 'SESSION_STORAGE_LETTERS_TTL_SECONDS'
  | 'SESSION_STORAGE_PROGRAM_APPLICANT_TTL_SECONDS'
>;

/**
 * Resolved per-namespace session storage options registered as a singleton in Inversify DI.
 *
 * Namespaces fall into two categories:
 * - **Session-scoped read-through caches (`storageType: 'fixed'`)**: reconstructible
 *   snapshots of upstream Power Platform / Interop data with an explicit absolute TTL
 *   (`SESSION_STORAGE_CACHE_TTL_SECONDS` by default, with optional per-namespace overrides).
 *   Never extended on reads or session keepalive.
 * - **Multi-step workflow state (`storageType: 'sliding'`)**: non-reconstructible
 *   in-progress user flows whose TTL tracks the active Express session and extends on
 *   reads and session keepalive.
 */
@injectable()
export class SessionStorageConfig {
  // Session-scoped read-through caches (fixed / absolute TTL)
  readonly appealUploadEligibility: FixedSessionStorageOptions;
  readonly applicant: FixedSessionStorageOptions;
  readonly clientApplication: FixedSessionStorageOptions;
  readonly clientEligibility: FixedSessionStorageOptions;
  readonly evidentiaryDocuments: FixedSessionStorageOptions;
  readonly letters: FixedSessionStorageOptions;
  readonly programApplicant: FixedSessionStorageOptions;

  // Multi-step workflow state (sliding TTL)
  readonly documentUpload: SlidingSessionStorageOptions;
  readonly profileEmailAddressFlow: SlidingSessionStorageOptions;
  readonly protectedApplication: SlidingSessionStorageOptions;
  readonly publicApplication: SlidingSessionStorageOptions;
  readonly status: SlidingSessionStorageOptions;

  constructor(@inject(TYPES.ServerConfig) serverConfig: SessionStorageConfigEnv) {
    const defaultCacheTtl = serverConfig.SESSION_STORAGE_CACHE_TTL_SECONDS;

    // Session-scoped read-through caches (fixed / absolute TTL)
    this.appealUploadEligibility = { storageType: 'fixed', ttlSeconds: serverConfig.SESSION_STORAGE_APPEAL_UPLOAD_ELIGIBILITY_TTL_SECONDS ?? defaultCacheTtl };
    this.applicant = { storageType: 'fixed', fixedKey: SINGLE_ENTRY_KEY, ttlSeconds: serverConfig.SESSION_STORAGE_APPLICANT_TTL_SECONDS ?? defaultCacheTtl };
    this.clientApplication = { storageType: 'fixed', ttlSeconds: serverConfig.SESSION_STORAGE_CLIENT_APPLICATION_TTL_SECONDS ?? defaultCacheTtl };
    this.clientEligibility = { storageType: 'fixed', ttlSeconds: serverConfig.SESSION_STORAGE_CLIENT_ELIGIBILITY_TTL_SECONDS ?? defaultCacheTtl };
    this.evidentiaryDocuments = { storageType: 'fixed', fixedKey: SINGLE_ENTRY_KEY, ttlSeconds: serverConfig.SESSION_STORAGE_EVIDENTIARY_DOCUMENTS_TTL_SECONDS ?? defaultCacheTtl };
    this.letters = { storageType: 'fixed', fixedKey: SINGLE_ENTRY_KEY, ttlSeconds: serverConfig.SESSION_STORAGE_LETTERS_TTL_SECONDS ?? defaultCacheTtl };
    this.programApplicant = { storageType: 'fixed', fixedKey: SINGLE_ENTRY_KEY, ttlSeconds: serverConfig.SESSION_STORAGE_PROGRAM_APPLICANT_TTL_SECONDS ?? defaultCacheTtl };

    // Multi-step workflow state (sliding TTL)
    this.documentUpload = { storageType: 'sliding' };
    this.profileEmailAddressFlow = { storageType: 'sliding', fixedKey: SINGLE_ENTRY_KEY };
    this.protectedApplication = { storageType: 'sliding' };
    this.publicApplication = { storageType: 'sliding' };
    this.status = { storageType: 'sliding' };
  }
}
