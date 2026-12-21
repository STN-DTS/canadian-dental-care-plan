import { Result } from 'effect';
import { Buffer } from 'node:buffer';
import { timingSafeEqual } from 'node:crypto';

import { DEFAULT_AUTH_HANDSHAKE_TTL_SECONDS } from '~/.server/auth/auth-handshake-config-schema';
import { AuthHandshakeBindingMismatchError, AuthHandshakeNotFoundError } from '~/.server/auth/auth-handshake-store';
import type { AuthHandshake, ConsumeAuthHandshakeResult } from '~/.server/auth/auth-handshake-store';
import { BaseAuthHandshakeStore } from '~/.server/auth/auth-handshake-store-base';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';

const DEFAULT_MEMORY_MAX_SIZE = 1000;

type MemoryHandshakeEntry = Readonly<{
  handshake: AuthHandshake;
  bindingHash: string;
  expiresAt: number;
}>;

/**
 * Bounded in-memory per-state OIDC handshake store for local development and tests.
 */
export class MemoryAuthHandshakeStore extends BaseAuthHandshakeStore {
  private readonly log: Logger;
  private readonly entries = new Map<string, MemoryHandshakeEntry>();
  private readonly maxSize: number;

  constructor(maxSize = DEFAULT_MEMORY_MAX_SIZE, ttlSeconds = DEFAULT_AUTH_HANDSHAKE_TTL_SECONDS) {
    super(ttlSeconds);

    if (!Number.isSafeInteger(maxSize) || maxSize < 1) {
      throw new RangeError('Auth handshake memory store maxSize must be a positive safe integer.');
    }

    this.log = createLogger('MemoryAuthHandshakeStore');
    this.maxSize = maxSize;
    this.log.warn('MemoryAuthHandshakeStore is intended for development only; it is process-local and not suitable for multi-replica production deployments');
  }

  /**
   * Stores the handshake entry in memory with a `Temporal`-based expiry and evicts
   * overflow entries when `maxSize` is exceeded.
   */
  protected save(state: string, bindingHash: string, handshake: AuthHandshake): void {
    const now = Temporal.Now.instant().epochMilliseconds;
    const expiresAt = now + this.ttlSeconds * 1000;

    this.entries.delete(state);
    this.entries.set(state, { handshake, bindingHash, expiresAt });
    this.evictOverflowEntries(now);

    this.log.debug('Stored OIDC handshake transaction in memory');
  }

  /**
   * Verifies expiry and compares `bindingHash` in constant time, deleting and returning
   * the handshake only on a match so mismatched attempts cannot delete a victim's entry.
   */
  protected take(state: string, bindingHash: string): ConsumeAuthHandshakeResult {
    const entry = this.entries.get(state);

    if (!entry) {
      return Result.fail(new AuthHandshakeNotFoundError());
    }

    if (entry.expiresAt <= Temporal.Now.instant().epochMilliseconds) {
      this.entries.delete(state);
      return Result.fail(new AuthHandshakeNotFoundError());
    }

    const candidateHash = Buffer.from(bindingHash, 'utf8');
    const expectedHash = Buffer.from(entry.bindingHash, 'utf8');

    if (candidateHash.length !== expectedHash.length || !timingSafeEqual(candidateHash, expectedHash)) {
      return Result.fail(new AuthHandshakeBindingMismatchError());
    }

    this.entries.delete(state);
    return Result.succeed(entry.handshake);
  }

  /**
   * Enforces `maxSize` by purging expired transactions first and then evicting
   * the oldest remaining entries in insertion order.
   */
  private evictOverflowEntries(now: number): void {
    if (this.entries.size <= this.maxSize) {
      return;
    }

    for (const [existingKey, existingEntry] of this.entries) {
      if (existingEntry.expiresAt <= now) {
        this.entries.delete(existingKey);
      }
    }

    for (const oldestKey of this.entries.keys()) {
      if (this.entries.size <= this.maxSize) {
        break;
      }

      this.entries.delete(oldestKey);
    }
  }
}
