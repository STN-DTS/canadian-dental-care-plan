import { Option, Redacted, Result } from 'effect';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { RefreshTokenFailedError, RefreshTokenInvalidGrantError } from '~/.server/auth/auth-client';
import type { AuthClient } from '~/.server/auth/auth-client';
import type { AuthSessionIndex } from '~/.server/auth/auth-session-index';
import { DefaultIsamsSessionRefreshService, MemorySessionRefreshLock, RedisSessionRefreshLock } from '~/.server/auth/isams-session-refresh-service';
import type { RedisClient } from '~/.server/data/redis/redis-client';
import type { Session } from '~/.server/web/session';

const FIXED_NOW = Temporal.Instant.from('2026-07-01T12:00:00Z');
const FIXED_NOW_MS = FIXED_NOW.epochMilliseconds;

function createSession(values: Record<string, unknown>, id = 'sess-1') {
  const store = new Map(Object.entries(values));
  const session = mock<Session>({ id });
  session.find.mockImplementation(((key: string) => (store.has(key) ? Option.some(store.get(key)) : Option.none())) as Session['find']);
  session.set.mockImplementation(((key: string, value: unknown) => {
    store.set(key, value);
  }) as Session['set']);
  session.unset.mockImplementation(((key: string) => store.delete(key)) as Session['unset']);
  session.save.mockResolvedValue(undefined);
  session.reload.mockResolvedValue(undefined);
  session.destroy.mockResolvedValue(undefined);
  session.regenerate.mockResolvedValue(undefined);
  return { session, store };
}

function createService() {
  const authClient = mock<AuthClient>();
  const authSessionIndex = mock<AuthSessionIndex>();
  authSessionIndex.touchSession.mockResolvedValue(undefined);
  authSessionIndex.rotateSessionSid.mockResolvedValue(undefined);
  const refreshLock = new MemorySessionRefreshLock();
  const service = new DefaultIsamsSessionRefreshService(
    authClient,
    refreshLock,
    {
      SESSION_EXPIRES_SECONDS: 1200,
      AUTH_ISAMS_REQUEST_TIMEOUT_SECONDS: 10,
    },
    authSessionIndex,
  );
  return { authClient, authSessionIndex, refreshLock, service };
}

describe('DefaultIsamsSessionRefreshService', () => {
  it('rotates tokens under the per-session lock, saves before releasing lock, and keeps authCeilingAt immutable', async () => {
    vi.useFakeTimers({ now: FIXED_NOW });
    const { authClient, authSessionIndex, refreshLock, service } = createService();
    const releaseSpy = vi.spyOn(refreshLock, 'release');

    const ceilingAt = FIXED_NOW_MS + 3_600_000;
    const { session, store } = createSession({
      idToken: { sub: 'user-1', sid: 'sid-1' },
      userInfoToken: { sub: 'user-1', sin: '900000001' },
      accessToken: 'old-access',
      refreshToken: 'old-refresh',
      authTime: FIXED_NOW_MS - 300_000,
      authLastActivityAt: FIXED_NOW_MS - 60_000,
      authCeilingAt: ceilingAt,
    });

    authClient.refreshSession.mockResolvedValue(
      Result.succeed({
        accessToken: 'new-access',
        accessTokenExpiresAt: FIXED_NOW_MS + 600_000,
        idTokenRaw: 'new-id-jwt',
        idTokenExpiresAt: FIXED_NOW_MS + 7_200_000,
        refreshToken: 'new-refresh',
      }),
    );

    const outcome = await service.extendSession(session);

    expect(outcome).toBe('extended');
    expect(authClient.refreshSession).toHaveBeenCalledExactlyOnceWith({
      refreshToken: Redacted.make('old-refresh'),
      expectedSubject: 'user-1',
      expectedAuthTime: FIXED_NOW_MS - 300_000,
    });
    expect(store.get('accessToken')).toBe('new-access');
    expect(store.get('refreshToken')).toBe('new-refresh');
    expect(store.get('idTokenRaw')).toBe('new-id-jwt');
    expect(store.get('authCeilingAt')).toBe(ceilingAt);
    expect(store.get('authLastActivityAt')).toBe(FIXED_NOW_MS);
    expect(session.save).toHaveBeenCalledBefore(releaseSpy);
    expect(authSessionIndex.touchSession).toHaveBeenCalledExactlyOnceWith({ sessionId: 'sess-1', sub: 'user-1', sid: 'sid-1' });
  });

  it('prevents concurrent refresh double-spend by returning in_progress when lock is already held', async () => {
    vi.useFakeTimers({ now: FIXED_NOW });
    const { authClient, refreshLock, service } = createService();
    const owner = refreshLock.tryAcquire('sess-1', 30_000);
    expect(owner).toBeDefined();

    const { session } = createSession({
      idToken: { sub: 'user-1', sid: 'sid-1' },
      userInfoToken: { sub: 'user-1', sin: '900000001' },
      refreshToken: 'single-use-refresh',
      authLastActivityAt: FIXED_NOW_MS - 10_000,
      authCeilingAt: FIXED_NOW_MS + 3_600_000,
    });

    await expect(service.extendSession(session)).resolves.toBe('in_progress');
    expect(authClient.refreshSession).not.toHaveBeenCalled();
  });

  it('reloads under lock and skips duplicate refresh when another request already rotated the refresh token', async () => {
    vi.useFakeTimers({ now: FIXED_NOW });
    const { authClient, service } = createService();
    const { session, store } = createSession({
      idToken: { sub: 'user-1', sid: 'sid-1' },
      userInfoToken: { sub: 'user-1', sin: '900000001' },
      refreshToken: 'rt-1',
      authLastActivityAt: FIXED_NOW_MS - 10_000,
      authCeilingAt: FIXED_NOW_MS + 3_600_000,
    });

    session.reload.mockImplementation(async () => {
      await Promise.resolve();
      store.set('refreshToken', 'rt-2');
    });

    await expect(service.extendSession(session)).resolves.toBe('extended');
    expect(authClient.refreshSession).not.toHaveBeenCalled();
  });

  it('updates idToken.sid, re-indexes AuthSessionIndex, and clears stale accessTokenExpiresAt when expires_in is omitted', async () => {
    vi.useFakeTimers({ now: FIXED_NOW });
    const { authClient, authSessionIndex, service } = createService();
    const { session, store } = createSession({
      idToken: { sub: 'user-1', sid: 'sid-old' },
      userInfoToken: { sub: 'user-1', sin: '900000001' },
      accessToken: 'old-access',
      accessTokenExpiresAt: FIXED_NOW_MS - 1000,
      refreshToken: 'old-refresh',
      authLastActivityAt: FIXED_NOW_MS - 10_000,
      authCeilingAt: FIXED_NOW_MS + 3_600_000,
    });

    authClient.refreshSession.mockResolvedValue(
      Result.succeed({
        accessToken: 'new-access',
        idTokenRaw: 'new-id-jwt',
        idTokenExpiresAt: FIXED_NOW_MS + 3_600_000,
        refreshToken: 'new-refresh',
        sid: 'sid-new',
      }),
    );

    await expect(service.extendSession(session)).resolves.toBe('extended');
    expect(store.has('accessTokenExpiresAt')).toBe(false);
    expect(store.get('idToken')).toEqual({ sub: 'user-1', sid: 'sid-new' });
    expect(authSessionIndex.rotateSessionSid).toHaveBeenCalledExactlyOnceWith({
      sessionId: 'sess-1',
      storageId: 'sess-1',
      sub: 'user-1',
      sid: 'sid-new',
      previousSid: 'sid-old',
    });
  });

  it('does not fail idle check after provider RTT when user clicked extend right before idle expiry', async () => {
    vi.useFakeTimers({ now: FIXED_NOW });
    const { authClient, service } = createService();
    const { session } = createSession({
      idToken: { sub: 'user-1', sid: 'sid-1' },
      userInfoToken: { sub: 'user-1', sin: '900000001' },
      refreshToken: 'old-refresh',
      authLastActivityAt: FIXED_NOW_MS - 1_199_000,
      authCeilingAt: FIXED_NOW_MS + 3_600_000,
    });

    authClient.refreshSession.mockImplementation(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
      return Result.succeed({
        accessToken: 'new-access',
        accessTokenExpiresAt: FIXED_NOW_MS + 600_000,
        refreshToken: 'new-refresh',
      });
    });

    await expect(service.extendSession(session)).resolves.toBe('extended');
    expect(session.destroy).not.toHaveBeenCalled();
  });

  it('destroys session immediately on permanent identity integrity failures during refresh', async () => {
    vi.useFakeTimers({ now: FIXED_NOW });
    const { authClient, service } = createService();
    authClient.refreshSession.mockResolvedValue(Result.fail(new RefreshTokenFailedError({ reason: 'id_token_subject_mismatch' })));

    const { session } = createSession({
      idToken: { sub: 'user-1' },
      userInfoToken: { sub: 'user-1', sin: '900000001' },
      refreshToken: 'refresh-1',
      accessTokenExpiresAt: FIXED_NOW_MS + 300_000,
      authLastActivityAt: FIXED_NOW_MS - 10_000,
      authCeilingAt: FIXED_NOW_MS + 3_600_000,
    });

    await expect(service.extendSession(session)).resolves.toBe('expired');
    expect(session.destroy).toHaveBeenCalledOnce();
  });

  it('clears local session and sets authOmitMaxAge=true on RefreshTokenInvalidGrantError', async () => {
    vi.useFakeTimers({ now: FIXED_NOW });
    const { authClient, service } = createService();
    const { session, store } = createSession({
      idToken: { sub: 'user-1', sid: 'sid-1' },
      userInfoToken: { sub: 'user-1', sin: '900000001' },
      refreshToken: 'revoked-refresh',
      authLastActivityAt: FIXED_NOW_MS - 10_000,
      authCeilingAt: FIXED_NOW_MS + 3_600_000,
    });

    authClient.refreshSession.mockResolvedValue(Result.fail(new RefreshTokenInvalidGrantError()));

    await expect(service.extendSession(session)).resolves.toBe('reauth_required');
    expect(session.regenerate).toHaveBeenCalledExactlyOnceWith({ preserveOriginalId: false });
    expect(store.get('authOmitMaxAge')).toBe(true);
    expect(session.save).toHaveBeenCalledOnce();
  });

  it('destroys local session and returns expired when authCeilingAt or idle timeout is exceeded before calling provider', async () => {
    vi.useFakeTimers({ now: FIXED_NOW });
    const { authClient, service } = createService();

    const ceilingHit = createSession({
      idToken: { sub: 'user-1' },
      userInfoToken: { sub: 'user-1', sin: '900000001' },
      refreshToken: 'valid-refresh',
      authLastActivityAt: FIXED_NOW_MS - 10_000,
      authCeilingAt: FIXED_NOW_MS,
    });

    await expect(service.extendSession(ceilingHit.session)).resolves.toBe('expired');
    expect(ceilingHit.session.destroy).toHaveBeenCalledOnce();
    expect(authClient.refreshSession).not.toHaveBeenCalled();

    const idleExceeded = createSession({
      idToken: { sub: 'user-1' },
      userInfoToken: { sub: 'user-1', sin: '900000001' },
      refreshToken: 'valid-refresh',
      authLastActivityAt: FIXED_NOW_MS - 1_201_000,
      authCeilingAt: FIXED_NOW_MS + 3_600_000,
    });

    await expect(service.extendSession(idleExceeded.session)).resolves.toBe('expired');
    expect(idleExceeded.session.destroy).toHaveBeenCalledOnce();
    expect(authClient.refreshSession).not.toHaveBeenCalled();
  });

  it('preserves session on transient refresh failure when existing tokens are still valid, and expires when tokens are already expired', async () => {
    vi.useFakeTimers({ now: FIXED_NOW });
    const { authClient, service } = createService();
    authClient.refreshSession.mockResolvedValue(Result.fail(new RefreshTokenFailedError({ reason: 'temporarily_unavailable' })));

    const stillLive = createSession({
      idToken: { sub: 'user-1' },
      userInfoToken: { sub: 'user-1', sin: '900000001' },
      refreshToken: 'refresh-1',
      accessTokenExpiresAt: FIXED_NOW_MS + 120_000,
      idTokenExpiresAt: FIXED_NOW_MS + 300_000,
      authLastActivityAt: FIXED_NOW_MS - 10_000,
      authCeilingAt: FIXED_NOW_MS + 3_600_000,
    });
    await expect(service.extendSession(stillLive.session)).resolves.toBe('extended');
    expect(stillLive.session.destroy).not.toHaveBeenCalled();

    const alreadyExpired = createSession({
      idToken: { sub: 'user-1' },
      userInfoToken: { sub: 'user-1', sin: '900000001' },
      refreshToken: 'refresh-1',
      accessTokenExpiresAt: FIXED_NOW_MS - 1000,
      authLastActivityAt: FIXED_NOW_MS - 10_000,
      authCeilingAt: FIXED_NOW_MS + 3_600_000,
    });
    await expect(service.extendSession(alreadyExpired.session)).resolves.toBe('expired');
    expect(alreadyExpired.session.destroy).toHaveBeenCalledOnce();
  });

  it('acquires and releases Redis lock atomically via SET NX PX and Lua compare-and-delete', async () => {
    const mockRedis = {
      set: vi.fn().mockResolvedValueOnce('OK').mockResolvedValueOnce(null),
      eval: vi.fn().mockResolvedValue(1),
    };
    const lock = new RedisSessionRefreshLock({ SESSION_KEY_PREFIX: 'SESSION:' }, vi.fn().mockResolvedValue(mockRedis as unknown as RedisClient));

    const owner = await lock.tryAcquire('sess:1', 30_000);
    expect(owner).toEqual(expect.any(String));
    expect(mockRedis.set).toHaveBeenCalledWith('SESSION:AUTH_REFRESH_LOCK:sess%3A1', owner, { NX: true, PX: 30_000 });

    await expect(lock.tryAcquire('sess:1', 30_000)).resolves.toBeUndefined();

    await lock.release('sess:1', owner!);
    expect(mockRedis.eval).toHaveBeenCalledWith(expect.stringContaining('redis.call("del", KEYS[1])'), {
      keys: ['SESSION:AUTH_REFRESH_LOCK:sess%3A1'],
      arguments: [owner],
    });
  });
});
