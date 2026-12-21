import { ATTR_ERROR_TYPE } from '@opentelemetry/semantic-conventions';
import { inject, injectable } from 'inversify';

import type { AuthSessionIndexBackend, AuthSessionIndexKind, IndexedAuthSession, StoredAuthSessionMetadata } from '~/.server/auth/auth-session-index';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import { getRedisClient } from '~/.server/data/redis/redis-client';
import type { RedisClient } from '~/.server/data/redis/redis-client';
import { createLogger } from '~/.server/logging';
import { throwAppError } from '~/.server/utils/error-utils';
import { ErrorCodes } from '~/errors/error-codes';

const log = createLogger('RedisAuthSessionIndexBackend');

const AUTH_BCL_SEGMENT = 'AUTH_BCL';

type RedisAuthSessionIndexBackend_ServerConfig = Pick<ServerConfig, 'SESSION_KEY_PREFIX'>;

function resolveSessionBaseNamespace(prefix: string): string {
  return prefix.replace(/:+$/, '') || 'SESSION';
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
