import { ATTR_ERROR_TYPE } from '@opentelemetry/semantic-conventions';
import { ATTR_SESSION_ID } from '@opentelemetry/semantic-conventions/incubating';
import { Option, Redacted, Result } from 'effect';
import { inject, injectable, optional } from 'inversify';
import { randomUUID } from 'node:crypto';

import type { AuthClient, RefreshSessionError, RefreshedSessionResult } from '~/.server/auth/auth-client';
import type { AuthIdToken } from '~/.server/auth/auth-contracts';
import type { AuthSessionIndex } from '~/.server/auth/auth-session-index';
import { areAuthSessionTokensExpired, isAuthSessionCeilingReached } from '~/.server/auth/auth-session-lifecycle';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import { getRedisClient } from '~/.server/data/redis/redis-client';
import type { RedisClient } from '~/.server/data/redis/redis-client';
import { getSessionStorageId } from '~/.server/data/session-storage';
import { createLogger } from '~/.server/logging';
import { Traced } from '~/.server/observability/decorator';
import type { Session } from '~/.server/web/session';

const log = createLogger('AuthSessionRefreshService');

const REFRESH_LOCK_SEGMENT = 'AUTH_REFRESH_LOCK';
const MIN_REFRESH_LOCK_TTL_MS = 30_000;
const RELEASE_LOCK_LUA = 'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end';
const PERMANENT_REFRESH_FAILURE_REASONS = new Set(['id_token_subject_mismatch', 'id_token_auth_time_mismatch', 'id_token_auth_time_regression']);

export type ExtendAuthSessionResult = 'extended' | 'expired' | 'reauth_required' | 'transient_failure';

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
 * Coordinates OIDC session extension, rotating refresh token exchange, concurrency locking,
 * and 3-tier lifecycle enforcement on explicit `POST /api/session` (`extend`) calls.
 */
export interface AuthSessionRefreshService {
  extendSession(session: Session): Promise<ExtendAuthSessionResult>;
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

type DefaultAuthSessionRefreshService_ServerConfig = {
  readonly AUTH_ISAMS_REQUEST_TIMEOUT_SECONDS?: number;
};

type InFlightRefresh = Readonly<{
  ownerSession: Session;
  promise: Promise<ExtendAuthSessionResult>;
}>;

/**
 * Default {@link AuthSessionRefreshService} for standard OIDC providers with rotating refresh tokens.
 */
@injectable()
export class DefaultAuthSessionRefreshService implements AuthSessionRefreshService {
  private readonly authClient: AuthClient;
  private readonly refreshLock: SessionRefreshLock;
  private readonly authSessionIndex?: AuthSessionIndex;
  private readonly lockTtlMs: number;
  private readonly inFlightRefreshes = new Map<string, InFlightRefresh>();

  constructor(
    @inject(TYPES.AuthClient) authClient: AuthClient,
    @inject(TYPES.SessionRefreshLock) refreshLock: SessionRefreshLock,
    @inject(TYPES.ServerConfig) serverConfig: DefaultAuthSessionRefreshService_ServerConfig,
    @inject(TYPES.AuthSessionIndex) @optional() authSessionIndex?: AuthSessionIndex,
  ) {
    this.authClient = authClient;
    this.refreshLock = refreshLock;
    this.authSessionIndex = authSessionIndex;
    const requestTimeoutSeconds = serverConfig.AUTH_ISAMS_REQUEST_TIMEOUT_SECONDS ?? 10;
    this.lockTtlMs = Math.max(MIN_REFRESH_LOCK_TTL_MS, requestTimeoutSeconds * 2_000 + 5_000);
  }

  @Traced()
  async extendSession(session: Session): Promise<ExtendAuthSessionResult> {
    const idTokenOption = session.find('idToken');

    if (Option.isNone(idTokenOption)) {
      return 'extended';
    }

    const userInfoTokenOption = session.find('userInfoToken');

    if (Option.isSome(userInfoTokenOption) && userInfoTokenOption.value.mocked) {
      return 'extended';
    }

    const sessionId = session.id;
    const existingRefresh = this.inFlightRefreshes.get(sessionId);

    if (existingRefresh) {
      log.debug('Awaiting in-flight session refresh on same instance', { [ATTR_SESSION_ID]: sessionId });
      const outcome = await existingRefresh.promise;

      // Detach a distinct request's stale Express session handle so `rolling: true` does not
      // re-emit the invalidated old session cookie and clobber the owner request's rotated cookie.
      if (existingRefresh.ownerSession !== session && (outcome === 'expired' || outcome === 'reauth_required')) {
        await session.destroy().catch(() => {});
      }

      return outcome;
    }

    const promise = this.extendSessionOnce(session).finally(() => {
      this.inFlightRefreshes.delete(sessionId);
    });
    this.inFlightRefreshes.set(sessionId, { ownerSession: session, promise });
    return await promise;
  }

  private async extendSessionOnce(session: Session): Promise<ExtendAuthSessionResult> {
    const nowMs = Temporal.Now.instant().epochMilliseconds;

    if (isAuthSessionCeilingReached({ session, nowMs })) {
      await session.destroy();
      return 'expired';
    }

    const refreshToken = this.findActiveRefreshToken(session);

    if (!refreshToken) {
      return await this.fallbackWithoutRefresh({ session, nowMs, saveBeforeUnlock: false });
    }

    const sessionId = session.id;
    let ownerToken: string | undefined;

    try {
      ownerToken = await this.refreshLock.tryAcquire(sessionId, this.lockTtlMs);
    } catch {
      log.warn('Failed to acquire per-session refresh lock', { [ATTR_ERROR_TYPE]: 'session_refresh_lock_acquire_failed', [ATTR_SESSION_ID]: sessionId });
      return await this.handleTransientRefreshFailure({ session, nowMs });
    }

    if (!ownerToken) {
      log.debug('Session refresh already in progress on another instance', { [ATTR_SESSION_ID]: sessionId });
      return 'transient_failure';
    }

    try {
      return await this.refreshLockedSession({ session, preLockRefreshToken: refreshToken });
    } finally {
      try {
        await this.refreshLock.release(sessionId, ownerToken);
      } catch {
        log.warn('Failed to release per-session refresh lock', { [ATTR_ERROR_TYPE]: 'session_refresh_lock_release_failed', [ATTR_SESSION_ID]: sessionId });
      }
    }
  }

  /**
   * Reloads the persisted session under the per-session lock, guards against stale pre-lock snapshots
   * and concurrent logouts, performs the refresh token grant, and routes failure outcomes.
   */
  private async refreshLockedSession({ session, preLockRefreshToken }: { readonly session: Session; readonly preLockRefreshToken: string }): Promise<ExtendAuthSessionResult> {
    const reloadedIdToken = await this.reloadLiveIdToken({ session });

    if (!reloadedIdToken) {
      return 'expired';
    }

    const lockedNowMs = Temporal.Now.instant().epochMilliseconds;

    if (isAuthSessionCeilingReached({ session, nowMs: lockedNowMs })) {
      await session.destroy();
      return 'expired';
    }

    const reloadedRefreshToken = this.findActiveRefreshToken(session);

    if (!reloadedRefreshToken) {
      return await this.fallbackWithoutRefresh({ session, nowMs: lockedNowMs, saveBeforeUnlock: true });
    }

    if (reloadedRefreshToken !== preLockRefreshToken) {
      log.debug('Refresh token already rotated by a preceding request; skipping duplicate refresh', { [ATTR_SESSION_ID]: session.id });
      return areAuthSessionTokensExpired({ session, nowMs: lockedNowMs }) ? 'expired' : 'extended';
    }

    const expectedAuthTime = Option.getOrUndefined(session.find('authTime'));
    const refreshed = await this.authClient.refreshSession({
      refreshToken: Redacted.make(reloadedRefreshToken),
      expectedSubject: reloadedIdToken.sub,
      ...(expectedAuthTime !== undefined && { expectedAuthTime }),
    });

    if (Result.isFailure(refreshed)) {
      return await this.handleRefreshFailure({ session, failure: refreshed.failure, nowMs: lockedNowMs });
    }

    return await this.applyRefreshedTokens({ session, reloadedIdToken, tokens: refreshed.success });
  }

  private async handleRefreshFailure({ session, failure, nowMs }: { readonly session: Session; readonly failure: RefreshSessionError; readonly nowMs: number }): Promise<ExtendAuthSessionResult> {
    const sessionId = session.id;

    if (failure._tag === 'RefreshTokenInvalidGrantError') {
      log.warn('Refresh token rejected with invalid_grant; clearing local session for re-authentication without max_age', {
        [ATTR_ERROR_TYPE]: 'refresh_token_invalid_grant',
        [ATTR_SESSION_ID]: sessionId,
      });
      await session.regenerate({ preserveOriginalId: false });
      session.set('authOmitMaxAge', true);
      await session.save();
      return 'reauth_required';
    }

    const reason = failure._tag === 'RefreshTokenFailedError' ? failure.reason : 'refresh_unsupported';
    const isFatal = failure._tag === 'RefreshTokenFailedError' && (failure.fatal === true || PERMANENT_REFRESH_FAILURE_REASONS.has(reason));

    if (isFatal) {
      log.error('OIDC refresh token exchange failed with fatal error; terminating session', { [ATTR_ERROR_TYPE]: reason, [ATTR_SESSION_ID]: sessionId });
      await session.destroy();
      return 'expired';
    }

    log.warn('OIDC refresh token exchange failed transiently; preserving local session', { [ATTR_ERROR_TYPE]: reason, [ATTR_SESSION_ID]: sessionId });
    return await this.handleTransientRefreshFailure({ session, nowMs });
  }

  /**
   * Persists rotated provider tokens while keeping `authCeilingAt` immutable, then refreshes
   * or rotates the back-channel logout session index before the caller releases the lock.
   * Re-verifies session liveness and back-channel revocation before and after saving so a
   * concurrent logout cannot be resurrected by an in-flight refresh.
   */
  private async applyRefreshedTokens({ session, reloadedIdToken, tokens }: { readonly session: Session; readonly reloadedIdToken: AuthIdToken; readonly tokens: RefreshedSessionResult }): Promise<ExtendAuthSessionResult> {
    const currentIdToken = await this.reloadLiveIdToken({ session, expectedSub: reloadedIdToken.sub });

    if (!currentIdToken) {
      return 'expired';
    }

    const sessionId = session.id;
    const updatedNowMs = Temporal.Now.instant().epochMilliseconds;
    const previousSid = currentIdToken.sid;
    const updatedIdToken: AuthIdToken = tokens.sid && tokens.sid !== previousSid ? { ...currentIdToken, sid: tokens.sid } : currentIdToken;

    session.set('accessToken', tokens.accessToken);

    if (tokens.accessTokenExpiresAt !== undefined) {
      session.set('accessTokenExpiresAt', tokens.accessTokenExpiresAt);
    } else {
      session.unset('accessTokenExpiresAt');
    }

    if (tokens.refreshToken) {
      session.set('refreshToken', tokens.refreshToken);
    } else {
      log.warn('OIDC refresh response omitted rotated refresh_token; clearing consumed token', {
        [ATTR_ERROR_TYPE]: 'refresh_token_omitted_on_rotation',
        [ATTR_SESSION_ID]: sessionId,
      });
      session.unset('refreshToken');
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

    if (updatedIdToken !== currentIdToken) {
      session.set('idToken', updatedIdToken);
    }

    // Re-check ceiling and freshly applied token expiries.
    if (isAuthSessionCeilingReached({ session, nowMs: updatedNowMs }) || areAuthSessionTokensExpired({ session, nowMs: updatedNowMs })) {
      await session.destroy();
      return 'expired';
    }

    // Persist rotated refresh token before releasing the per-session lock.
    await session.save();

    if (await this.isSessionRevoked(sessionId)) {
      log.debug('Session was revoked concurrently with refresh save; destroying resurrected session', { [ATTR_SESSION_ID]: sessionId });
      await session.destroy();
      return 'expired';
    }

    if (tokens.sid && tokens.sid !== previousSid) {
      await this.rotateSidSafely({ session, sub: reloadedIdToken.sub, previousSid, nextSid: tokens.sid });
    }

    return 'extended';
  }

  private findActiveRefreshToken(session: Session): string | undefined {
    const token = Option.getOrUndefined(session.find('refreshToken'));
    return token?.trim() ? token : undefined;
  }

  private async reloadLiveIdToken({ session, expectedSub }: { readonly session: Session; readonly expectedSub?: string }): Promise<AuthIdToken | undefined> {
    const sessionId = session.id;

    if (await this.isSessionRevoked(sessionId)) {
      log.debug('Session was revoked by back-channel logout; aborting refresh', { [ATTR_SESSION_ID]: sessionId });
      return undefined;
    }

    try {
      await session.reload();
    } catch {
      log.debug('Session no longer exists on reload; aborting refresh', { [ATTR_SESSION_ID]: sessionId });
      return undefined;
    }

    const idToken = Option.getOrUndefined(session.find('idToken'));

    if (!idToken || (expectedSub !== undefined && idToken.sub !== expectedSub)) {
      log.debug('Session identity is no longer active; aborting refresh', { [ATTR_SESSION_ID]: sessionId });
      return undefined;
    }

    return idToken;
  }

  private async handleTransientRefreshFailure({ session, nowMs }: { readonly session: Session; readonly nowMs: number }): Promise<ExtendAuthSessionResult> {
    if (areAuthSessionTokensExpired({ session, nowMs })) {
      await session.destroy();
      return 'expired';
    }

    return 'transient_failure';
  }

  private async isSessionRevoked(sessionId: string): Promise<boolean> {
    if (!this.authSessionIndex?.isSessionRevoked) {
      return false;
    }

    try {
      return await this.authSessionIndex.isSessionRevoked(sessionId);
    } catch {
      log.warn('Failed to check back-channel logout revocation status; failing closed', {
        [ATTR_ERROR_TYPE]: 'auth_session_revocation_check_failed',
        [ATTR_SESSION_ID]: sessionId,
      });
      return true;
    }
  }

  private async fallbackWithoutRefresh({ session, nowMs, saveBeforeUnlock }: { readonly session: Session; readonly nowMs: number; readonly saveBeforeUnlock: boolean }): Promise<ExtendAuthSessionResult> {
    if (areAuthSessionTokensExpired({ session, nowMs })) {
      await session.destroy();
      return 'expired';
    }

    if (saveBeforeUnlock) {
      await session.save();
    }

    return 'extended';
  }

  private async rotateSidSafely({ session, sub, previousSid, nextSid }: { readonly session: Session; readonly sub: string; readonly previousSid: string | undefined; readonly nextSid: string }): Promise<void> {
    if (!this.authSessionIndex) {
      return;
    }

    try {
      await this.authSessionIndex.rotateSessionSid({
        sessionId: session.id,
        storageId: getSessionStorageId(session),
        sub,
        sid: nextSid,
        ...(previousSid ? { previousSid } : {}),
      });
    } catch {
      log.warn('Failed to rotate sid in back-channel logout index', {
        [ATTR_ERROR_TYPE]: 'auth_session_index_reindex_failed',
        [ATTR_SESSION_ID]: session.id,
      });
    }
  }
}
