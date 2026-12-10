import { ATTR_ERROR_TYPE } from '@opentelemetry/semantic-conventions';
import { ATTR_SESSION_ID } from '@opentelemetry/semantic-conventions/incubating';
import { Option, Redacted, Result } from 'effect';
import { inject, injectable } from 'inversify';
import { randomUUID } from 'node:crypto';

import type { AuthClient } from '~/.server/auth/auth-client';
import type { AuthSessionIndex } from '~/.server/auth/auth-session-index';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import { getRedisClient } from '~/.server/data/redis/redis-client';
import type { RedisClient } from '~/.server/data/redis/redis-client';
import { createLogger } from '~/.server/logging';
import { Traced } from '~/.server/observability/decorator';
import type { Session } from '~/.server/web/session';

const log = createLogger('IsamsSessionRefreshService');

const REFRESH_LOCK_SEGMENT = 'AUTH_REFRESH_LOCK';
const DEFAULT_REFRESH_LOCK_TTL_MS = 30_000;
const RELEASE_LOCK_LUA = 'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end';

export type ExtendIsamsSessionResult = 'extended' | 'in_progress' | 'expired' | 'reauth_required';

/**
 * Per-session mutual exclusion lock preventing concurrent refresh token rotation requests
 * from double-spending a single-use rotating refresh token across pods or tabs.
 */
export interface SessionRefreshLock {
  /** Attempts to acquire the lock for `ttlMs`. Returns an owner token on success, or `undefined` when already held. */
  tryAcquire(sessionId: string, ttlMs: number): Promise<string | undefined> | string | undefined;

  /** Releases the lock only if still owned by `ownerToken`. */
  release(sessionId: string, ownerToken: string): Promise<void> | void;
}

/**
 * Coordinates iSAMS session extension, rotating refresh token exchange, concurrency locking,
 * and 3-tier lifecycle enforcement on explicit `POST /api/session` (`extend`) calls.
 */
export interface IsamsSessionRefreshService {
  extendSession(session: Session): Promise<ExtendIsamsSessionResult>;
}

type RedisSessionRefreshLock_ServerConfig = Pick<ServerConfig, 'SESSION_KEY_PREFIX'>;

/**
 * Distributed Redis lock using atomic `SET ... NX PX` and Lua compare-and-delete release.
 */
@injectable()
export class RedisSessionRefreshLock implements SessionRefreshLock {
  private readonly baseNamespace: string;
  private readonly getClient: () => Promise<RedisClient>;

  constructor(@inject(TYPES.ServerConfig) serverConfig: RedisSessionRefreshLock_ServerConfig, getClient: () => Promise<RedisClient> = getRedisClient) {
    this.baseNamespace = serverConfig.SESSION_KEY_PREFIX.replace(/:+$/, '') || 'SESSION';
    this.getClient = getClient;
  }

  private lockKey(sessionId: string): string {
    return `${this.baseNamespace}:${REFRESH_LOCK_SEGMENT}:${encodeURIComponent(sessionId)}`;
  }

  async tryAcquire(sessionId: string, ttlMs: number): Promise<string | undefined> {
    const client = await this.getClient();
    const owner = randomUUID();
    const reply = await client.set(this.lockKey(sessionId), owner, { NX: true, PX: ttlMs });
    return reply === 'OK' ? owner : undefined;
  }

  async release(sessionId: string, ownerToken: string): Promise<void> {
    const client = await this.getClient();
    await client.eval(RELEASE_LOCK_LUA, { keys: [this.lockKey(sessionId)], arguments: [ownerToken] });
  }
}

/**
 * In-process per-session refresh lock for local development and tests using `Temporal.Now` expiry.
 */
@injectable()
export class MemorySessionRefreshLock implements SessionRefreshLock {
  private readonly locks = new Map<string, { readonly owner: string; readonly expiresAt: number }>();

  tryAcquire(sessionId: string, ttlMs: number): string | undefined {
    const now = Temporal.Now.instant().epochMilliseconds;
    const existing = this.locks.get(sessionId);

    if (existing && existing.expiresAt > now) {
      return undefined;
    }

    const owner = randomUUID();
    this.locks.set(sessionId, { owner, expiresAt: now + ttlMs });
    return owner;
  }

  release(sessionId: string, ownerToken: string): void {
    const existing = this.locks.get(sessionId);

    if (existing?.owner === ownerToken) {
      this.locks.delete(sessionId);
    }
  }
}

type DefaultIsamsSessionRefreshService_ServerConfig = Pick<ServerConfig, 'SESSION_EXPIRES_SECONDS'>;

/**
 * Default {@link IsamsSessionRefreshService} bound only when `AUTH_PROVIDER=isams`.
 */
@injectable()
export class DefaultIsamsSessionRefreshService implements IsamsSessionRefreshService {
  private readonly authClient: AuthClient;
  private readonly refreshLock: SessionRefreshLock;
  private readonly authSessionIndex: AuthSessionIndex;
  private readonly idleTimeoutMs: number;

  constructor(
    @inject(TYPES.AuthClient) authClient: AuthClient,
    @inject(TYPES.SessionRefreshLock) refreshLock: SessionRefreshLock,
    @inject(TYPES.AuthSessionIndex) authSessionIndex: AuthSessionIndex,
    @inject(TYPES.ServerConfig) serverConfig: DefaultIsamsSessionRefreshService_ServerConfig,
  ) {
    this.authClient = authClient;
    this.refreshLock = refreshLock;
    this.authSessionIndex = authSessionIndex;
    this.idleTimeoutMs = serverConfig.SESSION_EXPIRES_SECONDS * 1000;
  }

  @Traced()
  async extendSession(session: Session): Promise<ExtendIsamsSessionResult> {
    const idTokenOption = session.find('idToken');

    if (Option.isNone(idTokenOption)) {
      return 'extended';
    }

    const userInfoTokenOption = session.find('userInfoToken');

    if (Option.isSome(userInfoTokenOption) && userInfoTokenOption.value.mocked) {
      return 'extended';
    }

    const idToken = idTokenOption.value;
    const nowMs = Temporal.Now.instant().epochMilliseconds;

    if (this.isIdleOrCeilingExceeded(session, nowMs)) {
      await session.destroy();
      return 'expired';
    }

    const refreshTokenOption = session.find('refreshToken');

    if (Option.isNone(refreshTokenOption) || !refreshTokenOption.value.trim()) {
      if (this.areTokensExpired(session, nowMs)) {
        await session.destroy();
        return 'expired';
      }

      await this.recordActivityAndTouchIndex(session, idToken.sub, idToken.sid, nowMs);
      return 'extended';
    }

    const sessionId = session.id;
    let ownerToken: string | undefined;

    try {
      ownerToken = await this.refreshLock.tryAcquire(sessionId, DEFAULT_REFRESH_LOCK_TTL_MS);
    } catch {
      log.warn('Failed to acquire per-session refresh lock', { [ATTR_ERROR_TYPE]: 'session_refresh_lock_acquire_failed', [ATTR_SESSION_ID]: sessionId });
      return await this.fallbackWithoutRefresh(session, idToken.sub, idToken.sid, nowMs);
    }

    if (!ownerToken) {
      log.debug('Session refresh already in progress on another request', { [ATTR_SESSION_ID]: sessionId });
      return 'in_progress';
    }

    try {
      const expectedAuthTime = Option.getOrUndefined(session.find('authTime'));
      const refreshed = await this.authClient.refreshSession({
        refreshToken: Redacted.make(refreshTokenOption.value),
        expectedSubject: idToken.sub,
        ...(expectedAuthTime !== undefined && { expectedAuthTime }),
      });

      if (Result.isFailure(refreshed)) {
        if (refreshed.failure._tag === 'RefreshTokenInvalidGrantError') {
          log.warn('Refresh token rejected with invalid_grant; clearing local session for re-authentication without max_age', {
            [ATTR_ERROR_TYPE]: 'refresh_token_invalid_grant',
            [ATTR_SESSION_ID]: sessionId,
          });
          // Clear local auth session (without calling end_session_endpoint) and instruct /auth/login to omit max_age once.
          await session.regenerate({ preserveOriginalId: false });
          session.set('authOmitMaxAge', true);
          await session.save();
          return 'reauth_required';
        }

        const reason = refreshed.failure._tag === 'RefreshTokenFailedError' ? refreshed.failure.reason : 'refresh_unsupported';
        log.warn('iSAMS refresh token exchange failed', { [ATTR_ERROR_TYPE]: reason, [ATTR_SESSION_ID]: sessionId });
        return await this.fallbackWithoutRefresh(session, idToken.sub, idToken.sid, nowMs);
      }

      const tokens = refreshed.success;
      const updatedNowMs = Temporal.Now.instant().epochMilliseconds;

      session.set('accessToken', tokens.accessToken);

      if (tokens.accessTokenExpiresAt !== undefined) {
        session.set('accessTokenExpiresAt', tokens.accessTokenExpiresAt);
      }

      if (tokens.refreshToken) {
        session.set('refreshToken', tokens.refreshToken);
      }

      if (tokens.idTokenRaw) {
        session.set('idTokenRaw', tokens.idTokenRaw);
      }

      if (tokens.idTokenExpiresAt !== undefined) {
        session.set('idTokenExpiresAt', tokens.idTokenExpiresAt);
      }

      if (tokens.authTime !== undefined) {
        session.set('authTime', tokens.authTime);
      }

      // Preserve immutable `authCeilingAt`; only refresh sliding activity and index timestamps.
      session.set('authLastActivityAt', updatedNowMs);
      session.set('authSessionIndexTouchedAt', updatedNowMs);

      // Persist rotated refresh token before releasing the per-session lock.
      await session.save();
      await this.touchIndexSafely(sessionId, idToken.sub, idToken.sid);
      return 'extended';
    } finally {
      try {
        await this.refreshLock.release(sessionId, ownerToken);
      } catch {
        log.warn('Failed to release per-session refresh lock', { [ATTR_ERROR_TYPE]: 'session_refresh_lock_release_failed', [ATTR_SESSION_ID]: sessionId });
      }
    }
  }

  private isIdleOrCeilingExceeded(session: Session, nowMs: number): boolean {
    const ceilingAt = session.find('authCeilingAt');

    if (Option.isSome(ceilingAt) && nowMs >= ceilingAt.value) {
      log.debug('iSAMS session absolute ceiling reached during extend', { [ATTR_SESSION_ID]: session.id });
      return true;
    }

    const lastActivityAt = session.find('authLastActivityAt');

    if (Option.isSome(lastActivityAt) && nowMs - lastActivityAt.value > this.idleTimeoutMs) {
      log.debug('iSAMS session idle timeout exceeded during extend', { [ATTR_SESSION_ID]: session.id });
      return true;
    }

    return false;
  }

  private areTokensExpired(session: Session, nowMs: number): boolean {
    const idTokenExpiresAt = session.find('idTokenExpiresAt');

    if (Option.isSome(idTokenExpiresAt) && nowMs >= idTokenExpiresAt.value) {
      return true;
    }

    const accessTokenExpiresAt = session.find('accessTokenExpiresAt');
    return Option.isSome(accessTokenExpiresAt) && nowMs >= accessTokenExpiresAt.value;
  }

  private async fallbackWithoutRefresh(session: Session, sub: string, sid: string | undefined, nowMs: number): Promise<ExtendIsamsSessionResult> {
    if (this.areTokensExpired(session, nowMs)) {
      await session.destroy();
      return 'expired';
    }

    await this.recordActivityAndTouchIndex(session, sub, sid, nowMs);
    return 'extended';
  }

  private async recordActivityAndTouchIndex(session: Session, sub: string, sid: string | undefined, nowMs: number): Promise<void> {
    session.set('authLastActivityAt', nowMs);
    session.set('authSessionIndexTouchedAt', nowMs);
    await this.touchIndexSafely(session.id, sub, sid);
  }

  private async touchIndexSafely(sessionId: string, sub: string, sid: string | undefined): Promise<void> {
    try {
      await this.authSessionIndex.touchSession({
        sessionId,
        sub,
        ...(sid ? { sid } : {}),
      });
    } catch {
      log.warn('Failed to refresh back-channel logout index TTL on session extend', {
        [ATTR_ERROR_TYPE]: 'auth_session_index_touch_failed',
        [ATTR_SESSION_ID]: sessionId,
      });
    }
  }
}
