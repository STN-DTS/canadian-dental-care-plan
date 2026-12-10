import { ATTR_ERROR_TYPE } from '@opentelemetry/semantic-conventions';
import { ATTR_SESSION_ID } from '@opentelemetry/semantic-conventions/incubating';
import { Option } from 'effect';
import { inject, injectable } from 'inversify';

import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import { getRedisClient } from '~/.server/data/redis/redis-client';
import type { RedisClient } from '~/.server/data/redis/redis-client';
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

const AUTH_BCL_SEGMENT = 'AUTH_BCL';
const AUTH_BCL_JTI_SEGMENT = `${AUTH_BCL_SEGMENT}:JTI`;
const MIN_SESSION_INDEX_TTL_SECONDS = 3600;
const DEFAULT_MEMORY_MAX_SIZE = 1000;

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
  touch(kind: AuthSessionIndexKind, key: string, sessionId: string, ttlMs: number): Promise<void> | void;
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

  /** Refreshes the reverse-index TTL for an active session (for example on session extend or rolling validation). */
  touchSession(entry: Pick<IndexedAuthSession, 'sessionId' | 'sub' | 'sid'>): Promise<void>;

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
}

function parseStoredMetadata(raw: string): StoredAuthSessionMetadata | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);

    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return undefined;
    }

    const record = parsed as Record<string, unknown>;

    if (typeof record.storageId !== 'string' || !record.storageId || typeof record.sub !== 'string' || !record.sub) {
      return undefined;
    }

    if (record.sid !== undefined && (typeof record.sid !== 'string' || !record.sid)) {
      return undefined;
    }

    return {
      storageId: record.storageId,
      sub: record.sub,
      ...(record.sid ? { sid: record.sid } : {}),
    };
  } catch {
    return undefined;
  }
}

type RedisAuthSessionIndexBackend_ServerConfig = Pick<ServerConfig, 'SESSION_KEY_PREFIX'>;

/**
 * Redis 8.0+ reverse session index backed by per-field expiring hashes (`HSETEX ... PX`).
 */
@injectable()
export class RedisAuthSessionIndexBackend implements AuthSessionIndexBackend {
  private readonly baseNamespace: string;
  private readonly getClient: () => Promise<RedisClient>;

  constructor(@inject(TYPES.ServerConfig) serverConfig: RedisAuthSessionIndexBackend_ServerConfig, getClient: () => Promise<RedisClient> = getRedisClient) {
    this.baseNamespace = resolveSessionBaseNamespace(serverConfig.SESSION_KEY_PREFIX);
    this.getClient = getClient;
  }

  private hashKey(kind: AuthSessionIndexKind, key: string): string {
    return `${this.baseNamespace}:${AUTH_BCL_SEGMENT}:${kind}:${encodeURIComponent(key)}`;
  }

  async put(kind: AuthSessionIndexKind, key: string, sessionId: string, metadata: StoredAuthSessionMetadata, ttlMs: number): Promise<void> {
    const client = await this.getClient();
    const serialized = JSON.stringify(metadata);
    const reply = await client.hSetEx(this.hashKey(kind, key), [sessionId, serialized], { expiration: { type: 'PX', value: ttlMs } });

    if (reply !== 1) {
      throwAppError('Auth session index entry could not be written.', ErrorCodes.PLT_SESS_STORAGE_OPERATION_FAILED);
    }
  }

  async touch(kind: AuthSessionIndexKind, key: string, sessionId: string, ttlMs: number): Promise<void> {
    const client = await this.getClient();
    await client.hpExpire(this.hashKey(kind, key), sessionId, ttlMs);
  }

  async remove(kind: AuthSessionIndexKind, key: string, sessionId: string): Promise<void> {
    const client = await this.getClient();
    await client.hDel(this.hashKey(kind, key), sessionId);
  }

  async list(kind: AuthSessionIndexKind, key: string): Promise<readonly IndexedAuthSession[]> {
    const client = await this.getClient();
    const fields = await client.hGetAll(this.hashKey(kind, key));
    const results: IndexedAuthSession[] = [];

    for (const [sessionId, raw] of Object.entries(fields)) {
      const metadata = parseStoredMetadata(raw);

      if (!metadata) {
        log.warn('Skipping malformed auth session index entry', { [ATTR_ERROR_TYPE]: 'auth_session_index_malformed' });
        continue;
      }

      results.push({ sessionId, ...metadata });
    }

    return results;
  }
}

type MemoryIndexEntry = {
  readonly bucketKey: string;
  readonly sessionId: string;
  readonly metadata: StoredAuthSessionMetadata;
  expiresAt: number;
};

type MemoryAuthSessionIndexBackend_ServerConfig = Pick<ServerConfig, 'SESSION_STORAGE_MEMORY_MAX_SIZE'>;

/**
 * In-memory reverse session index for local development and tests, using `Temporal.Now` expiry.
 */
@injectable()
export class MemoryAuthSessionIndexBackend implements AuthSessionIndexBackend {
  private readonly entries = new Map<string, MemoryIndexEntry>();
  private readonly buckets = new Map<string, Set<string>>();
  private readonly maxSize: number;

  constructor(@inject(TYPES.ServerConfig) serverConfig: MemoryAuthSessionIndexBackend_ServerConfig) {
    const maxSize = serverConfig.SESSION_STORAGE_MEMORY_MAX_SIZE;
    this.maxSize = Number.isSafeInteger(maxSize) && maxSize >= 1 ? maxSize : DEFAULT_MEMORY_MAX_SIZE;
  }

  private bucketKey(kind: AuthSessionIndexKind, key: string): string {
    return `${kind}:${encodeURIComponent(key)}`;
  }

  private entryKey(bucketKey: string, sessionId: string): string {
    return `${bucketKey.length}:${bucketKey}:${sessionId}`;
  }

  private deleteEntry(entryKey: string): void {
    const existing = this.entries.get(entryKey);

    if (!existing) {
      return;
    }

    this.entries.delete(entryKey);
    const bucket = this.buckets.get(existing.bucketKey);

    if (bucket) {
      bucket.delete(entryKey);

      if (bucket.size === 0) {
        this.buckets.delete(existing.bucketKey);
      }
    }
  }

  private pruneExpired(now: number): void {
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) {
        this.deleteEntry(key);
      }
    }
  }

  put(kind: AuthSessionIndexKind, key: string, sessionId: string, metadata: StoredAuthSessionMetadata, ttlMs: number): void {
    const now = Temporal.Now.instant().epochMilliseconds;
    const bucketKey = this.bucketKey(kind, key);
    const entryKey = this.entryKey(bucketKey, sessionId);

    this.deleteEntry(entryKey);

    if (this.entries.size >= this.maxSize) {
      this.pruneExpired(now);
    }

    while (this.entries.size >= this.maxSize) {
      const oldestKey = this.entries.keys().next().value;

      if (oldestKey === undefined) {
        break;
      }

      this.deleteEntry(oldestKey);
    }

    this.entries.set(entryKey, { bucketKey, sessionId, metadata, expiresAt: now + ttlMs });
    let bucket = this.buckets.get(bucketKey);

    if (!bucket) {
      bucket = new Set();
      this.buckets.set(bucketKey, bucket);
    }

    bucket.add(entryKey);
  }

  touch(kind: AuthSessionIndexKind, key: string, sessionId: string, ttlMs: number): void {
    const now = Temporal.Now.instant().epochMilliseconds;
    const bucketKey = this.bucketKey(kind, key);
    const entryKey = this.entryKey(bucketKey, sessionId);
    const existing = this.entries.get(entryKey);

    if (!existing) {
      return;
    }

    if (existing.expiresAt <= now) {
      this.deleteEntry(entryKey);
      return;
    }

    // Refresh both expiry and LRU recency order.
    this.entries.delete(entryKey);
    existing.expiresAt = now + ttlMs;
    this.entries.set(entryKey, existing);
  }

  remove(kind: AuthSessionIndexKind, key: string, sessionId: string): void {
    const bucketKey = this.bucketKey(kind, key);
    this.deleteEntry(this.entryKey(bucketKey, sessionId));
  }

  list(kind: AuthSessionIndexKind, key: string): readonly IndexedAuthSession[] {
    const now = Temporal.Now.instant().epochMilliseconds;
    const bucketKey = this.bucketKey(kind, key);
    const bucket = this.buckets.get(bucketKey);

    if (!bucket) {
      return [];
    }

    const results: IndexedAuthSession[] = [];

    for (const entryKey of Array.from(bucket)) {
      const entry = this.entries.get(entryKey);

      if (!entry || entry.expiresAt <= now) {
        this.deleteEntry(entryKey);
        continue;
      }

      results.push({ sessionId: entry.sessionId, ...entry.metadata });
    }

    return results;
  }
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

type DefaultAuthSessionIndex_ServerConfig = Pick<ServerConfig, 'SESSION_EXPIRES_SECONDS' | 'SESSION_STORAGE_TTL_OFFSET_SECONDS'>;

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
    const ttlSeconds = calculateSessionTtlSeconds(serverConfig.SESSION_EXPIRES_SECONDS, serverConfig.SESSION_STORAGE_TTL_OFFSET_SECONDS);
    this.indexBackend = indexBackend;
    this.jtiStore = jtiStore;
    this.terminator = terminator;
    this.ttlMs = Math.max(ttlSeconds, MIN_SESSION_INDEX_TTL_SECONDS) * 1000;
  }

  @Traced()
  async registerSession(entry: IndexedAuthSession): Promise<void> {
    const metadata: StoredAuthSessionMetadata = {
      storageId: entry.storageId,
      sub: entry.sub,
      ...(entry.sid ? { sid: entry.sid } : {}),
    };

    const operations: Promise<void>[] = [Promise.resolve(this.indexBackend.put('SUB', entry.sub, entry.sessionId, metadata, this.ttlMs))];

    if (entry.sid) {
      operations.push(Promise.resolve(this.indexBackend.put('SID', entry.sid, entry.sessionId, metadata, this.ttlMs)));
    }

    await Promise.all(operations);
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
  async touchSession(entry: Pick<IndexedAuthSession, 'sessionId' | 'sub' | 'sid'>): Promise<void> {
    const operations: Promise<void>[] = [Promise.resolve(this.indexBackend.touch('SUB', entry.sub, entry.sessionId, this.ttlMs))];

    if (entry.sid) {
      operations.push(Promise.resolve(this.indexBackend.touch('SID', entry.sid, entry.sessionId, this.ttlMs)));
    }

    await Promise.all(operations);
  }

  @Traced()
  async unregisterSession(entry: Pick<IndexedAuthSession, 'sessionId' | 'sub' | 'sid'>): Promise<void> {
    const operations: Promise<void>[] = [Promise.resolve(this.indexBackend.remove('SUB', entry.sub, entry.sessionId))];

    if (entry.sid) {
      operations.push(Promise.resolve(this.indexBackend.remove('SID', entry.sid, entry.sessionId)));
    }

    await Promise.all(operations);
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

  private async teardownSession(entry: IndexedAuthSession, preserveStorage: boolean): Promise<IndexedAuthSession> {
    const teardownSteps: Promise<void>[] = [this.terminator.destroyExpressSession(entry.sessionId)];

    if (!preserveStorage) {
      teardownSteps.push(this.terminator.deleteSessionStorage(entry.storageId));
    }

    await Promise.all(teardownSteps);
    return entry;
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
