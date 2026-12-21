// @vitest-environment node

import { Result } from 'effect';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { DEFAULT_AUTH_HANDSHAKE_TTL_SECONDS } from '~/.server/auth/auth-handshake-config-schema';
import { AuthHandshakeBindingMismatchError, AuthHandshakeNotFoundError } from '~/.server/auth/auth-handshake-store';
import { RedisAuthHandshakeStore } from '~/.server/auth/auth-handshake-store-redis';
import type { RedisClient } from '~/.server/data/redis/redis-client';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';

function createFakeRedisClient() {
  const store = new Map<string, { value: string; ttlSeconds?: number }>();
  const set = vi.fn(async (key: string, value: string, options?: { expiration?: { type: string; value: number } }) => {
    store.set(key, { value, ttlSeconds: options?.expiration?.value });
    return await Promise.resolve('OK');
  });

  // Simulates the atomic Lua check-and-delete script behavior against the in-memory map.
  const evalFn = vi.fn(async (_script: string, options?: { keys?: string[]; arguments?: string[] }) => {
    const key = options?.keys?.[0];
    const expectedHash = options?.arguments?.[0];

    if (!key || !expectedHash) {
      return await Promise.resolve(null);
    }

    const record = store.get(key);

    if (!record) {
      return await Promise.resolve(null);
    }

    const { value } = record;

    if (value.length < 65 || value[64] !== ':' || value.slice(0, 64) !== expectedHash) {
      return await Promise.resolve('MISMATCH');
    }

    store.delete(key);
    return await Promise.resolve(`OK:${value.slice(65)}`);
  });

  const client = { set, eval: evalFn } as unknown as RedisClient;
  return { client, evalFn, set, store };
}

describe('RedisAuthHandshakeStore', () => {
  it.each([
    ['SESSION:', 'SESSION:auth:tx:redis-state-1'],
    ['CDCP', 'CDCP:auth:tx:redis-state-1'],
    [':::', 'SESSION:auth:tx:redis-state-1'],
  ])('normalizes key prefix [%s] -> [%s] with configured EX TTL and SHA-256 binding hash prefix', async (prefix, expectedKey) => {
    const { client, set, store } = createFakeRedisClient();
    const handshakeStore = new RedisAuthHandshakeStore(prefix, DEFAULT_AUTH_HANDSHAKE_TTL_SECONDS, async () => await Promise.resolve(client));

    const { bindingToken } = await handshakeStore.create({
      state: 'redis-state-1',
      codeVerifier: 'verifier-1',
      nonce: 'nonce-1',
      returnUrl: '/en/protected/home',
    });

    expect(set).toHaveBeenCalledOnce();
    const [key, storedValue, options] = set.mock.calls[0]!;
    expect(key).toBe(expectedKey);
    expect(options).toEqual({ expiration: { type: 'EX', value: DEFAULT_AUTH_HANDSHAKE_TTL_SECONDS } });

    const expectedHash = createHash('sha256').update(bindingToken).digest('hex');
    expect(storedValue).toBe(`${expectedHash}:${JSON.stringify({ codeVerifier: 'verifier-1', nonce: 'nonce-1', returnUrl: '/en/protected/home' })}`);
    expect(store.has(expectedKey)).toBe(true);
  });

  it('atomically verifies binding hash, preserves victim key on mismatch, and consumes once on match', async () => {
    const { client, evalFn, store } = createFakeRedisClient();
    const handshakeStore = new RedisAuthHandshakeStore('SESSION:', DEFAULT_AUTH_HANDSHAKE_TTL_SECONDS, async () => await Promise.resolve(client));

    const { bindingToken } = await handshakeStore.create({
      state: 'redis-state-csrf',
      codeVerifier: 'verifier-csrf',
      nonce: 'nonce-csrf',
      returnUrl: '/en/protected/profile',
    });

    // Invalid state or missing binding token fails without hitting Redis.
    expect(await handshakeStore.consume('a'.repeat(129), bindingToken)).toEqual(Result.fail(new AuthHandshakeNotFoundError()));
    expect(await handshakeStore.consume('redis-state-csrf', '')).toEqual(Result.fail(new AuthHandshakeBindingMismatchError()));
    expect(evalFn).not.toHaveBeenCalled();

    // Wrong binding token returns binding_mismatch and leaves Redis key untouched.
    expect(await handshakeStore.consume('redis-state-csrf', 'attacker-token')).toEqual(Result.fail(new AuthHandshakeBindingMismatchError()));
    expect(store.has('SESSION:auth:tx:redis-state-csrf')).toBe(true);

    // Matching binding token consumes and deletes the key.
    expect(await handshakeStore.consume('redis-state-csrf', bindingToken)).toEqual(Result.succeed({ codeVerifier: 'verifier-csrf', nonce: 'nonce-csrf', returnUrl: '/en/protected/profile' }));
    expect(store.has('SESSION:auth:tx:redis-state-csrf')).toBe(false);

    // Replay returns not_found.
    expect(await handshakeStore.consume('redis-state-csrf', bindingToken)).toEqual(Result.fail(new AuthHandshakeNotFoundError()));
  });

  it('logs a fixed error type and returns not_found when stored Redis payload is malformed', async () => {
    const logger = mock<Logger>();
    vi.mocked(createLogger).mockReturnValueOnce(logger);
    const { client, store } = createFakeRedisClient();
    const handshakeStore = new RedisAuthHandshakeStore('SESSION:', DEFAULT_AUTH_HANDSHAKE_TTL_SECONDS, async () => await Promise.resolve(client));
    const token = 'valid-token';
    const hash = createHash('sha256').update(token).digest('hex');
    store.set('SESSION:auth:tx:corrupt', { value: `${hash}:not-json` });

    expect(await handshakeStore.consume('corrupt', token)).toEqual(Result.fail(new AuthHandshakeNotFoundError()));
    expect(logger.warn).toHaveBeenCalledWith('Stored OIDC handshake payload in Redis is invalid', {
      'error.type': 'auth_handshake_payload_invalid',
    });
  });
});
