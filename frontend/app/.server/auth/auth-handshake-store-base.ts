import { Result } from 'effect';
import { createHash, randomBytes } from 'node:crypto';

import { DEFAULT_AUTH_HANDSHAKE_TTL_SECONDS } from '~/.server/auth/auth-handshake-config-schema';
import { AuthHandshakeBindingMismatchError, AuthHandshakeNotFoundError, isValidAuthState } from '~/.server/auth/auth-handshake-store';
import type { AuthHandshake, AuthHandshakeStore, ConsumeAuthHandshakeResult, CreateAuthHandshakeInput, CreateAuthHandshakeResult } from '~/.server/auth/auth-handshake-store';
import { Traced } from '~/.server/observability/decorator';

function generateBindingToken(): string {
  return randomBytes(32).toString('base64url');
}

function hashBindingToken(bindingToken: string): string {
  return createHash('sha256').update(bindingToken).digest('hex');
}

/**
 * Shared Template Method base for per-state OIDC handshake stores.
 *
 * Centralizes binding-token generation, SHA-256 hashing, state/token guards,
 * TTL validation, and OpenTelemetry tracing so concrete backends only implement persistence.
 */
export abstract class BaseAuthHandshakeStore implements AuthHandshakeStore {
  protected readonly ttlSeconds: number;

  protected constructor(ttlSeconds = DEFAULT_AUTH_HANDSHAKE_TTL_SECONDS) {
    if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds < 1) {
      throw new RangeError('Auth handshake store ttlSeconds must be a positive safe integer.');
    }

    this.ttlSeconds = ttlSeconds;
  }

  @Traced()
  async create({ state, codeVerifier, maxAge, nonce, returnUrl }: CreateAuthHandshakeInput): Promise<CreateAuthHandshakeResult> {
    const bindingToken = generateBindingToken();
    const bindingHash = hashBindingToken(bindingToken);
    const handshake: AuthHandshake = {
      codeVerifier,
      ...(maxAge !== undefined && { maxAge }),
      nonce,
      returnUrl,
    };
    await this.save(state, bindingHash, handshake);
    return { bindingToken };
  }

  @Traced()
  async consume(state: string, bindingToken: string): Promise<ConsumeAuthHandshakeResult> {
    if (!isValidAuthState(state)) {
      return Result.fail(new AuthHandshakeNotFoundError());
    }

    if (!bindingToken) {
      return Result.fail(new AuthHandshakeBindingMismatchError());
    }

    return await this.take(state, hashBindingToken(bindingToken));
  }

  /**
   * Persists a handshake transaction and its SHA-256 binding hash under `state`
   * with the store's configured `ttlSeconds`.
   */
  protected abstract save(state: string, bindingHash: string, handshake: AuthHandshake): Promise<void> | void;

  /**
   * Atomically verifies `bindingHash` and consumes the stored handshake for `state`.
   * Must leave the stored entry untouched when the binding hash does not match.
   */
  protected abstract take(state: string, bindingHash: string): Promise<ConsumeAuthHandshakeResult> | ConsumeAuthHandshakeResult;
}
