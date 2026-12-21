import { inject, injectable } from 'inversify';

import type { AuthSessionIndexBackend, AuthSessionIndexKind, IndexedAuthSession, StoredAuthSessionMetadata } from '~/.server/auth/auth-session-index';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';

const DEFAULT_MEMORY_MAX_SIZE = 1000;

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
