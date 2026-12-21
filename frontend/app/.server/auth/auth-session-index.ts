import { ATTR_ERROR_TYPE } from '@opentelemetry/semantic-conventions';
import { ATTR_SESSION_ID } from '@opentelemetry/semantic-conventions/incubating';
import { Option } from 'effect';
import { inject, injectable } from 'inversify';

import { DEFAULT_ISAMS_SESSION_MAX_LIFETIME_SECONDS } from '~/.server/auth/auth-provider-config-schema';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import { calculateSessionTtlSeconds } from '~/.server/data/session-storage';
import type { Store } from '~/.server/data/store/store';
import { MemoryStore } from '~/.server/data/store/store-memory';
import { RedisStore } from '~/.server/data/store/store-redis';
import { createLogger } from '~/.server/logging';
import { Traced } from '~/.server/observability/decorator';
import { deleteSessionStorage } from '~/.server/routes/data/session-storage';
import { throwAppError } from '~/.server/utils/error-utils';
import { hasSingleton, singleton } from '~/.server/utils/instance-registry';
import { ErrorCodes } from '~/errors/error-codes';

const log = createLogger('AuthSessionIndex');

const AUTH_BCL_JTI_SEGMENT = 'AUTH_BCL:JTI';

function resolveSessionBaseNamespace(prefix: string): string {
  return prefix.replace(/:+$/, '') || 'SESSION';
}

type AuthLogoutTokenStore_ServerConfig = Pick<ServerConfig, 'SESSION_KEY_PREFIX' | 'SESSION_STORAGE_MEMORY_MAX_SIZE' | 'SESSION_STORAGE_TYPE'>;

/**
 * Creates the `jti` deduplication store for back-channel logout tokens using the active session storage backend.
 */
export function createAuthLogoutTokenStore(serverConfig: AuthLogoutTokenStore_ServerConfig): Store<boolean> {
  const jtiNamespace = `${resolveSessionBaseNamespace(serverConfig.SESSION_KEY_PREFIX)}:${AUTH_BCL_JTI_SEGMENT}`;
  return serverConfig.SESSION_STORAGE_TYPE === 'redis' ? new RedisStore<boolean>(jtiNamespace, {}) : new MemoryStore<boolean>({ maxSize: serverConfig.SESSION_STORAGE_MEMORY_MAX_SIZE });
}

export type AuthSessionIndexKind = 'SID' | 'SUB';

/**
 * Opaque session coordinates stored in the reverse index (no PII).
 */
export interface IndexedAuthSession {
  readonly sessionId: string;
  readonly storageId: string;
  readonly sub: string;
  readonly sid?: string;
}

/**
 * Target claims extracted from a validated OIDC Back-Channel Logout `logout_token`.
 */
export interface BackchannelLogoutMatch {
  readonly sid?: string;
  readonly sub?: string;
}

/**
 * Outcome of terminating sessions matching a back-channel logout request.
 */
export interface DestroyMatchingSessionsResult {
  readonly destroyedSessionCount: number;
  readonly subjects: readonly string[];
}

/**
 * Stored reverse-index metadata per session (no PII).
 */
export type StoredAuthSessionMetadata = {
  readonly storageId: string;
  readonly sub: string;
  readonly sid?: string;
};

/**
 * Storage backend for the `sid`/`sub` → session reverse index.
 */
export interface AuthSessionIndexBackend {
  put(kind: AuthSessionIndexKind, key: string, sessionId: string, metadata: StoredAuthSessionMetadata, ttlMs: number): Promise<void> | void;
  remove(kind: AuthSessionIndexKind, key: string, sessionId: string): Promise<void> | void;
  list(kind: AuthSessionIndexKind, key: string): Promise<readonly IndexedAuthSession[]> | readonly IndexedAuthSession[];
}

/**
 * Destroys Express sessions and session-scoped feature storage by identifier.
 */
export interface AuthSessionTerminator {
  destroyExpressSession(sessionId: string): Promise<void>;
  deleteSessionStorage(storageId: string): Promise<void>;
}

/**
 * Reverse session index and `jti` deduplication store for OIDC Back-Channel Logout.
 */
export interface AuthSessionIndex {
  /** Indexes an authenticated session under its `sub` and optional `sid`. */
  registerSession(entry: IndexedAuthSession): Promise<void>;

  /**
   * Updates the session's indexed `sid` in place without removing its `sub` entry,
   * then removes only the superseded `previousSid` entry when it changed.
   */
  rotateSessionSid(entry: IndexedAuthSession & { readonly previousSid?: string }): Promise<void>;

  /** Removes an indexed session (for example on user-initiated logout or session regeneration). */
  unregisterSession(entry: Pick<IndexedAuthSession, 'sessionId' | 'sub' | 'sid'>): Promise<void>;

  /**
   * Destroys all Express sessions and session-scoped storage matching the logout target,
   * then cleans up their reverse-index entries.
   *
   * Matching rules (OIDC Back-Channel Logout 1.0 Section 2.6):
   * - When `sid` is provided, matches sessions indexed under `sid` (and if `sub` is also provided,
   *   requires `entry.sub === sub`). Shared `storageId`s still owned by another live session for
   *   that subject are preserved.
   * - When only `sub` is provided, matches all sessions indexed under `sub`.
   */
  destroyMatchingSessions(target: BackchannelLogoutMatch): Promise<DestroyMatchingSessionsResult>;

  /** Returns true when a `logout_token` `jti` has already been processed within its replay window. */
  hasProcessedLogoutToken(jti: string): Promise<boolean>;

  /** Marks a `logout_token` `jti` as processed for `ttlSeconds`. Call only after teardown succeeds. */
  markLogoutTokenProcessed(jti: string, ttlSeconds: number): Promise<void>;

  /** Returns true when `sessionId` has been revoked by back-channel logout (guards in-flight session writes from resurrecting it). */
  isSessionRevoked?(sessionId: string): Promise<boolean>;
}

/**
 * Default {@link AuthSessionTerminator} using the registered Express session store and feature session storage.
 */
@injectable()
export class DefaultAuthSessionTerminator implements AuthSessionTerminator {
  async destroyExpressSession(sessionId: string): Promise<void> {
    if (!hasSingleton('expressSessionStore')) {
      throwAppError('Express session store is unavailable.', ErrorCodes.PLT_SESS_EXPRESS_SESSION_UNAVAILABLE);
    }

    const expressSessionStore = singleton('expressSessionStore');

    await new Promise<void>((resolve, reject) => {
      expressSessionStore.destroy(sessionId, (error) => {
        if (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
          return;
        }

        resolve();
      });
    });
  }

  async deleteSessionStorage(storageId: string): Promise<void> {
    await deleteSessionStorage(storageId);
  }
}

type DefaultAuthSessionIndex_ServerConfig = Pick<ServerConfig, 'SESSION_EXPIRES_SECONDS' | 'SESSION_STORAGE_TTL_OFFSET_SECONDS'> & {
  readonly AUTH_ISAMS_SESSION_MAX_LIFETIME_SECONDS?: number;
};

/**
 * Inversify-managed {@link AuthSessionIndex} with injected reverse-index backend, `jti` store, and session terminator.
 */
@injectable()
export class DefaultAuthSessionIndex implements AuthSessionIndex {
  private readonly indexBackend: AuthSessionIndexBackend;
  private readonly jtiStore: Store<boolean>;
  private readonly terminator: AuthSessionTerminator;
  private readonly ttlMs: number;

  constructor(
    @inject(TYPES.AuthSessionIndexBackend) indexBackend: AuthSessionIndexBackend,
    @inject(TYPES.AuthLogoutTokenStore) jtiStore: Store<boolean>,
    @inject(TYPES.AuthSessionTerminator) terminator: AuthSessionTerminator,
    @inject(TYPES.ServerConfig) serverConfig: DefaultAuthSessionIndex_ServerConfig,
  ) {
    const sessionTtlSeconds = calculateSessionTtlSeconds(serverConfig.SESSION_EXPIRES_SECONDS, serverConfig.SESSION_STORAGE_TTL_OFFSET_SECONDS);
    const maxLifetimeSeconds = serverConfig.AUTH_ISAMS_SESSION_MAX_LIFETIME_SECONDS ?? DEFAULT_ISAMS_SESSION_MAX_LIFETIME_SECONDS;
    this.indexBackend = indexBackend;
    this.jtiStore = jtiStore;
    this.terminator = terminator;
    // Bound index TTL to at least the absolute session ceiling so live sessions remain revocable without periodic touches.
    this.ttlMs = Math.max(sessionTtlSeconds, maxLifetimeSeconds) * 1000;
  }

  private async runForSessionKeys(entry: Pick<IndexedAuthSession, 'sub' | 'sid'>, operation: (kind: AuthSessionIndexKind, key: string) => Promise<void>): Promise<void> {
    const operations: Promise<void>[] = [operation('SUB', entry.sub)];

    if (entry.sid) {
      operations.push(operation('SID', entry.sid));
    }

    await Promise.all(operations);
  }

  @Traced()
  async registerSession(entry: IndexedAuthSession): Promise<void> {
    const metadata: StoredAuthSessionMetadata = {
      storageId: entry.storageId,
      sub: entry.sub,
      ...(entry.sid ? { sid: entry.sid } : {}),
    };

    await this.runForSessionKeys(entry, async (kind, key) => {
      await this.indexBackend.put(kind, key, entry.sessionId, metadata, this.ttlMs);
    });
    log.trace('Indexed authenticated session for back-channel logout', { [ATTR_SESSION_ID]: entry.sessionId });
  }

  @Traced()
  async rotateSessionSid({ previousSid, ...entry }: IndexedAuthSession & { readonly previousSid?: string }): Promise<void> {
    await this.registerSession(entry);

    if (previousSid && previousSid !== entry.sid) {
      await Promise.resolve(this.indexBackend.remove('SID', previousSid, entry.sessionId));
    }
  }

  @Traced()
  async unregisterSession(entry: Pick<IndexedAuthSession, 'sessionId' | 'sub' | 'sid'>): Promise<void> {
    await this.runForSessionKeys(entry, async (kind, key) => {
      await this.indexBackend.remove(kind, key, entry.sessionId);
    });
    log.trace('Removed authenticated session from back-channel logout index', { [ATTR_SESSION_ID]: entry.sessionId });
  }

  @Traced()
  async destroyMatchingSessions({ sid, sub }: BackchannelLogoutMatch): Promise<DestroyMatchingSessionsResult> {
    const normalizedSid = sid?.trim();
    const normalizedSub = sub?.trim();

    if (!normalizedSid && !normalizedSub) {
      return { destroyedSessionCount: 0, subjects: [] };
    }

    const candidates = normalizedSid //
      ? (await this.indexBackend.list('SID', normalizedSid)).filter((entry) => !normalizedSub || entry.sub === normalizedSub)
      : await this.indexBackend.list('SUB', normalizedSub!);

    const matchedBySessionId = new Map(candidates.map((entry) => [entry.sessionId, entry]));

    if (matchedBySessionId.size === 0) {
      return { destroyedSessionCount: 0, subjects: [] };
    }

    const preservedStorageIds = normalizedSid ? await this.findPreservedStorageIds(matchedBySessionId) : new Set<string>();
    const subjects = new Set<string>();
    let destroyedSessionCount = 0;
    let firstError: unknown;

    const outcomes = await Promise.allSettled([...matchedBySessionId.values()].map(async (entry) => await this.teardownSession(entry, preservedStorageIds.has(entry.storageId))));

    const cleanupPromises: Promise<void>[] = [];

    for (const outcome of outcomes) {
      if (outcome.status === 'rejected') {
        firstError ??= outcome.reason;
        continue;
      }

      const entry = outcome.value;
      destroyedSessionCount += 1;
      subjects.add(entry.sub);

      cleanupPromises.push(
        this.unregisterSession(entry).catch(() => {
          log.warn('Failed to remove destroyed session from back-channel logout index', {
            [ATTR_ERROR_TYPE]: 'auth_session_index_cleanup_failed',
            [ATTR_SESSION_ID]: entry.sessionId,
          });
        }),
      );
    }

    await Promise.all(cleanupPromises);

    if (firstError !== undefined) {
      throw firstError;
    }

    return {
      destroyedSessionCount,
      subjects: [...subjects],
    };
  }

  /**
   * Collects `storageId`s still owned by surviving sessions for the same subject(s),
   * preventing a stale `sid` logout from wiping shared storage after `preserveOriginalId` re-authentication.
   */
  private async findPreservedStorageIds(matchedBySessionId: ReadonlyMap<string, IndexedAuthSession>): Promise<ReadonlySet<string>> {
    const matchedSubjects = [...new Set([...matchedBySessionId.values()].map((entry) => entry.sub))];
    const subjectEntries = await Promise.all(matchedSubjects.map(async (subject) => await this.indexBackend.list('SUB', subject)));
    const preserved = new Set<string>();

    for (const entries of subjectEntries) {
      for (const surviving of entries) {
        if (!matchedBySessionId.has(surviving.sessionId)) {
          preserved.add(surviving.storageId);
        }
      }
    }

    return preserved;
  }

  private static revokedSessionKey(sessionId: string): string {
    return `REVOKED:${sessionId}`;
  }

  private async teardownSession(entry: IndexedAuthSession, preserveStorage: boolean): Promise<IndexedAuthSession> {
    // Mark session revoked before deleting it so an in-flight token refresh cannot resurrect it on save.
    await this.jtiStore.set({
      key: DefaultAuthSessionIndex.revokedSessionKey(entry.sessionId),
      value: true,
      ttlSeconds: Math.ceil(this.ttlMs / 1000),
    });

    const teardownSteps: Promise<void>[] = [this.terminator.destroyExpressSession(entry.sessionId)];

    if (!preserveStorage) {
      teardownSteps.push(this.terminator.deleteSessionStorage(entry.storageId));
    }

    await Promise.all(teardownSteps);
    return entry;
  }

  @Traced()
  async isSessionRevoked(sessionId: string): Promise<boolean> {
    return Option.isSome(await this.jtiStore.find(DefaultAuthSessionIndex.revokedSessionKey(sessionId)));
  }

  @Traced()
  async hasProcessedLogoutToken(jti: string): Promise<boolean> {
    return Option.isSome(await this.jtiStore.find(jti));
  }

  @Traced()
  async markLogoutTokenProcessed(jti: string, ttlSeconds: number): Promise<void> {
    await this.jtiStore.set({ key: jti, value: true, ttlSeconds });
  }
}
