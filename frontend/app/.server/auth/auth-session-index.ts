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
import { hasSingleton, singleton } from '~/.server/utils/instance-registry';

const log = createLogger('AuthSessionIndex');

const AUTH_BCL_SEGMENT = 'AUTH_BCL';
const MIN_SESSION_INDEX_TTL_SECONDS = 3600;
const DEFAULT_MEMORY_MAX_SIZE = 1000;

type IndexKind = 'SID' | 'SUB';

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
 * Reverse session index and `jti` deduplication store for OIDC Back-Channel Logout.
 */
export interface AuthSessionIndex {
  /** Indexes an authenticated session under its `sub` and optional `sid`. */
  registerSession(entry: IndexedAuthSession): Promise<void>;

  /** Refreshes the reverse-index TTL for an active session (for example on session extend). */
  touchSession(entry: Pick<IndexedAuthSession, 'sessionId' | 'sub' | 'sid'>): Promise<void>;

  /** Removes an indexed session (for example on user-initiated logout or session regeneration). */
  unregisterSession(entry: Pick<IndexedAuthSession, 'sessionId' | 'sub' | 'sid'>): Promise<void>;

  /**
   * Destroys all Express sessions and session-scoped storage matching the logout target,
   * then cleans up their reverse-index entries.
   *
   * Matching rules (OIDC Back-Channel Logout 1.0 Section 2.6):
   * - When `sid` is provided, matches sessions indexed under `sid` (and if `sub` is also provided,
   *   requires `entry.sub === sub`).
   * - When only `sub` is provided, matches all sessions indexed under `sub`.
   */
  destroyMatchingSessions(target: BackchannelLogoutMatch): Promise<DestroyMatchingSessionsResult>;

  /** Returns true when a `logout_token` `jti` has already been processed within its replay window. */
  hasProcessedLogoutToken(jti: string): Promise<boolean>;

  /** Marks a `logout_token` `jti` as processed for `ttlSeconds`. Call only after teardown succeeds. */
  markLogoutTokenProcessed(jti: string, ttlSeconds: number): Promise<void>;
}

type StoredSessionMetadata = {
  readonly storageId: string;
  readonly sub: string;
  readonly sid?: string;
};

interface SessionIndexBackend {
  put(kind: IndexKind, key: string, sessionId: string, metadata: StoredSessionMetadata, ttlMs: number): Promise<void> | void;
  touch(kind: IndexKind, key: string, sessionId: string, ttlMs: number): Promise<void> | void;
  remove(kind: IndexKind, key: string, sessionId: string): Promise<void> | void;
  list(kind: IndexKind, key: string): Promise<readonly IndexedAuthSession[]> | readonly IndexedAuthSession[];
}

function parseStoredMetadata(raw: string): StoredSessionMetadata | undefined {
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

class RedisSessionIndexBackend implements SessionIndexBackend {
  private readonly baseNamespace: string;
  private readonly getClient: () => Promise<RedisClient>;

  constructor(baseNamespace: string, getClient: () => Promise<RedisClient>) {
    this.baseNamespace = baseNamespace;
    this.getClient = getClient;
  }

  private hashKey(kind: IndexKind, key: string): string {
    return `${this.baseNamespace}:${AUTH_BCL_SEGMENT}:${kind}:${encodeURIComponent(key)}`;
  }

  async put(kind: IndexKind, key: string, sessionId: string, metadata: StoredSessionMetadata, ttlMs: number): Promise<void> {
    const client = await this.getClient();
    const serialized = JSON.stringify(metadata);
    const reply = await client.hSetEx(this.hashKey(kind, key), [sessionId, serialized], { expiration: { type: 'PX', value: ttlMs } });

    if (reply !== 1) {
      throw new Error('Auth session index entry could not be written.');
    }
  }

  async touch(kind: IndexKind, key: string, sessionId: string, ttlMs: number): Promise<void> {
    const client = await this.getClient();
    await client.hpExpire(this.hashKey(kind, key), sessionId, ttlMs);
  }

  async remove(kind: IndexKind, key: string, sessionId: string): Promise<void> {
    const client = await this.getClient();
    await client.hDel(this.hashKey(kind, key), sessionId);
  }

  async list(kind: IndexKind, key: string): Promise<readonly IndexedAuthSession[]> {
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
  readonly metadata: StoredSessionMetadata;
  expiresAt: number;
};

class MemorySessionIndexBackend implements SessionIndexBackend {
  private readonly entries = new Map<string, MemoryIndexEntry>();
  private readonly buckets = new Map<string, Set<string>>();
  private readonly maxSize: number;

  constructor(maxSize: number) {
    this.maxSize = Number.isSafeInteger(maxSize) && maxSize >= 1 ? maxSize : DEFAULT_MEMORY_MAX_SIZE;
  }

  private bucketKey(kind: IndexKind, key: string): string {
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

  put(kind: IndexKind, key: string, sessionId: string, metadata: StoredSessionMetadata, ttlMs: number): void {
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

  touch(kind: IndexKind, key: string, sessionId: string, ttlMs: number): void {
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

    existing.expiresAt = now + ttlMs;
  }

  remove(kind: IndexKind, key: string, sessionId: string): void {
    const bucketKey = this.bucketKey(kind, key);
    this.deleteEntry(this.entryKey(bucketKey, sessionId));
  }

  list(kind: IndexKind, key: string): readonly IndexedAuthSession[] {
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

export interface CreateAuthSessionIndexOptions {
  readonly backend: 'redis' | 'memory';
  readonly keyPrefix: string;
  readonly ttlSeconds: number;
  readonly memoryMaxSize?: number;
  readonly getRedisClient?: () => Promise<RedisClient>;
  readonly destroyExpressSession?: (sessionId: string) => Promise<void>;
  readonly deleteSessionStorage?: (storageId: string) => Promise<void>;
}

async function defaultDestroyExpressSession(sessionId: string): Promise<void> {
  if (!hasSingleton('expressSessionStore')) {
    throw new Error('Express session store is unavailable.');
  }

  const expressSessionStore = singleton('expressSessionStore');

  await new Promise<void>((resolve, reject) => {
    expressSessionStore.destroy(sessionId, (error) => {
      if (error) {
        reject(error);
        return;
      }

      resolve();
    });
  });
}

class AuthSessionIndexImpl implements AuthSessionIndex {
  private readonly indexBackend: SessionIndexBackend;
  private readonly jtiStore: Store<boolean>;
  private readonly ttlMs: number;
  private readonly destroyExpressSessionFn: (sessionId: string) => Promise<void>;
  private readonly deleteSessionStorageFn: (storageId: string) => Promise<void>;

  constructor(options: CreateAuthSessionIndexOptions) {
    const baseNamespace = options.keyPrefix.replace(/:+$/, '') || 'SESSION';
    const redisClientFactory = options.getRedisClient ?? getRedisClient;
    const jtiNamespace = `${baseNamespace}:${AUTH_BCL_SEGMENT}:JTI`;

    this.ttlMs = Math.max(options.ttlSeconds, MIN_SESSION_INDEX_TTL_SECONDS) * 1000;
    this.indexBackend =
      options.backend === 'redis' //
        ? new RedisSessionIndexBackend(baseNamespace, redisClientFactory)
        : new MemorySessionIndexBackend(options.memoryMaxSize ?? DEFAULT_MEMORY_MAX_SIZE);
    this.jtiStore =
      options.backend === 'redis' //
        ? new RedisStore<boolean>(jtiNamespace, { client: redisClientFactory })
        : new MemoryStore<boolean>({ maxSize: options.memoryMaxSize ?? DEFAULT_MEMORY_MAX_SIZE });
    this.destroyExpressSessionFn = options.destroyExpressSession ?? defaultDestroyExpressSession;
    this.deleteSessionStorageFn = options.deleteSessionStorage ?? deleteSessionStorage;
  }

  @Traced()
  async registerSession(entry: IndexedAuthSession): Promise<void> {
    const metadata: StoredSessionMetadata = {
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

    const uniqueEntries = new Map<string, IndexedAuthSession>();

    for (const entry of candidates) {
      uniqueEntries.set(entry.sessionId, entry);
    }

    const matchedEntries = [...uniqueEntries.values()];

    if (matchedEntries.length === 0) {
      return { destroyedSessionCount: 0, subjects: [] };
    }

    const subjects = new Set<string>();
    let destroyedSessionCount = 0;
    let firstError: unknown;

    const outcomes = await Promise.allSettled(
      matchedEntries.map(async (entry) => {
        await Promise.all([this.destroyExpressSessionFn(entry.sessionId), this.deleteSessionStorageFn(entry.storageId)]);
        return entry;
      }),
    );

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

  @Traced()
  async hasProcessedLogoutToken(jti: string): Promise<boolean> {
    return Option.isSome(await this.jtiStore.find(jti));
  }

  @Traced()
  async markLogoutTokenProcessed(jti: string, ttlSeconds: number): Promise<void> {
    await this.jtiStore.set({ key: jti, value: true, ttlSeconds });
  }
}

/**
 * Creates a standalone {@link AuthSessionIndex} instance (used by {@link DefaultAuthSessionIndex} and tests).
 */
export function createAuthSessionIndex(options: CreateAuthSessionIndexOptions): AuthSessionIndex {
  return new AuthSessionIndexImpl(options);
}

type DefaultAuthSessionIndex_ServerConfig = Pick<ServerConfig, 'SESSION_EXPIRES_SECONDS' | 'SESSION_KEY_PREFIX' | 'SESSION_STORAGE_MEMORY_MAX_SIZE' | 'SESSION_STORAGE_TTL_OFFSET_SECONDS' | 'SESSION_STORAGE_TYPE'>;

/**
 * Inversify-managed {@link AuthSessionIndex} configured from application server settings.
 */
@injectable()
export class DefaultAuthSessionIndex implements AuthSessionIndex {
  private readonly delegate: AuthSessionIndex;

  constructor(@inject(TYPES.ServerConfig) serverConfig: DefaultAuthSessionIndex_ServerConfig) {
    const ttlSeconds = calculateSessionTtlSeconds(serverConfig.SESSION_EXPIRES_SECONDS, serverConfig.SESSION_STORAGE_TTL_OFFSET_SECONDS);
    this.delegate = createAuthSessionIndex({
      backend: serverConfig.SESSION_STORAGE_TYPE,
      keyPrefix: serverConfig.SESSION_KEY_PREFIX,
      ttlSeconds,
      memoryMaxSize: serverConfig.SESSION_STORAGE_MEMORY_MAX_SIZE,
    });
  }

  async registerSession(entry: IndexedAuthSession): Promise<void> {
    await this.delegate.registerSession(entry);
  }

  async touchSession(entry: Pick<IndexedAuthSession, 'sessionId' | 'sub' | 'sid'>): Promise<void> {
    await this.delegate.touchSession(entry);
  }

  async unregisterSession(entry: Pick<IndexedAuthSession, 'sessionId' | 'sub' | 'sid'>): Promise<void> {
    await this.delegate.unregisterSession(entry);
  }

  async destroyMatchingSessions(target: BackchannelLogoutMatch): Promise<DestroyMatchingSessionsResult> {
    return await this.delegate.destroyMatchingSessions(target);
  }

  async hasProcessedLogoutToken(jti: string): Promise<boolean> {
    return await this.delegate.hasProcessedLogoutToken(jti);
  }

  async markLogoutTokenProcessed(jti: string, ttlSeconds: number): Promise<void> {
    await this.delegate.markLogoutTokenProcessed(jti, ttlSeconds);
  }
}
