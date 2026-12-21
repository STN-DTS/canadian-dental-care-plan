import { ATTR_ERROR_TYPE } from '@opentelemetry/semantic-conventions';
import { Option, Result, Schema } from 'effect';

import { DEFAULT_AUTH_HANDSHAKE_TTL_SECONDS } from '~/.server/auth/auth-handshake-config-schema';
import { AuthHandshakeBindingMismatchError, AuthHandshakeNotFoundError, AuthHandshakeSchema } from '~/.server/auth/auth-handshake-store';
import type { AuthHandshake, ConsumeAuthHandshakeResult } from '~/.server/auth/auth-handshake-store';
import { BaseAuthHandshakeStore } from '~/.server/auth/auth-handshake-store-base';
import { getRedisClient } from '~/.server/data/redis/redis-client';
import type { RedisClient } from '~/.server/data/redis/redis-client';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';

/**
 * Atomic Redis Lua script that verifies the 64-hex SHA-256 binding hash prefix
 * before deleting and returning the serialized handshake payload.
 *
 * Stored format: `<64-hex-sha256>:<json>`
 * Returns:
 * - `nil` when the key does not exist or has expired
 * - `'MISMATCH'` when the binding hash does not match (leaving the key intact)
 * - `'OK:<json>'` when the binding hash matches (atomically deleting the key)
 */
const CONSUME_HANDSHAKE_LUA = `
local value = redis.call("GET", KEYS[1])
if not value then
  return nil
end
if string.len(value) < 65 or string.sub(value, 65, 65) ~= ":" or string.sub(value, 1, 64) ~= ARGV[1] then
  return "MISMATCH"
end
redis.call("DEL", KEYS[1])
return "OK:" .. string.sub(value, 66)
`;

const AuthHandshakeJsonSchema = Schema.fromJsonString(AuthHandshakeSchema);
const encodeAuthHandshakeJson = Schema.encodeSync(AuthHandshakeJsonSchema);
const decodeAuthHandshakeJson = Schema.decodeUnknownOption(AuthHandshakeJsonSchema);

/**
 * Redis-backed per-state OIDC handshake store with atomic binding-hash verification and consumption.
 */
export class RedisAuthHandshakeStore extends BaseAuthHandshakeStore {
  private readonly log: Logger;
  private readonly keyPrefix: string;
  private readonly getClient: () => Promise<RedisClient>;

  constructor(keyPrefix: string, ttlSeconds = DEFAULT_AUTH_HANDSHAKE_TTL_SECONDS, getClient: () => Promise<RedisClient> = getRedisClient) {
    super(ttlSeconds);
    this.log = createLogger('RedisAuthHandshakeStore');
    this.keyPrefix = keyPrefix.replace(/:+$/, '') || 'SESSION';
    this.getClient = getClient;
  }

  /**
   * Builds the namespaced Redis key (`<prefix>:auth:tx:<state>`) for a pending handshake.
   */
  private getRedisKey(state: string): string {
    return `${this.keyPrefix}:auth:tx:${state}`;
  }

  /**
   * Writes `<bindingHash>:<json>` to Redis with an `EX` expiration of `ttlSeconds`.
   */
  protected async save(state: string, bindingHash: string, handshake: AuthHandshake): Promise<void> {
    const storedValue = `${bindingHash}:${encodeAuthHandshakeJson(handshake)}`;
    const client = await this.getClient();
    await client.set(this.getRedisKey(state), storedValue, {
      expiration: { type: 'EX', value: this.ttlSeconds },
    });

    this.log.debug('Stored OIDC handshake transaction in Redis');
  }

  /**
   * Executes the atomic Lua compare-and-delete script against Redis so a matching
   * `bindingHash` consumes the key once while a mismatch leaves the key intact.
   */
  protected async take(state: string, bindingHash: string): Promise<ConsumeAuthHandshakeResult> {
    const client = await this.getClient();
    const reply = await client.eval(CONSUME_HANDSHAKE_LUA, {
      keys: [this.getRedisKey(state)],
      arguments: [bindingHash],
    });

    if (reply === null) {
      return Result.fail(new AuthHandshakeNotFoundError());
    }

    if (reply === 'MISMATCH') {
      return Result.fail(new AuthHandshakeBindingMismatchError());
    }

    if (typeof reply === 'string' && reply.startsWith('OK:')) {
      return this.decodeStoredHandshake(reply.slice(3));
    }

    throw new TypeError('Redis returned an unexpected result while consuming an OIDC handshake.');
  }

  /**
   * Decodes and validates a consumed Redis JSON payload against `AuthHandshakeSchema`,
   * logging a fixed error type and failing with `AuthHandshakeNotFoundError` if malformed.
   */
  private decodeStoredHandshake(serialized: string): ConsumeAuthHandshakeResult {
    const handshake = decodeAuthHandshakeJson(serialized);

    if (Option.isSome(handshake)) {
      return Result.succeed(handshake.value);
    }

    this.log.warn('Stored OIDC handshake payload in Redis is invalid', {
      [ATTR_ERROR_TYPE]: 'auth_handshake_payload_invalid',
    });
    return Result.fail(new AuthHandshakeNotFoundError());
  }
}
