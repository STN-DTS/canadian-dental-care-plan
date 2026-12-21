import { Option, Redacted, Result } from 'effect';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { RefreshTokenFailedError, RefreshTokenInvalidGrantError } from '~/.server/auth/auth-client';
import type { AuthClient } from '~/.server/auth/auth-client';
import type { AuthSessionIndex } from '~/.server/auth/auth-session-index';
import { DefaultAuthSessionRefreshService, MemorySessionRefreshLock, RedisSessionRefreshLock } from '~/.server/auth/auth-session-refresh-service';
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
  authSessionIndex.rotateSessionSid.mockResolvedValue(undefined);
  const refreshLock = new MemorySessionRefreshLock();
  const service = new DefaultAuthSessionRefreshService(
    authClient,
    refreshLock,
    {
      AUTH_ISAMS_REQUEST_TIMEOUT_SECONDS: 10,
    },
    authSessionIndex,
  );
  return { authClient, authSessionIndex, refreshLock, service };
}

describe('DefaultAuthSessionRefreshService', () => {
  it('rotates tokens under the per-session lock, saves before releasing lock, and keeps authCeilingAt immutable', async () => {
    vi.useFakeTimers({ now: FIXED_NOW });
    const { authClient, refreshLock, service } = createService();
    const releaseSpy = vi.spyOn(refreshLock, 'release');

    const ceilingAt = FIXED_NOW_MS + 3_600_000;
    const { session, store } = createSession({
      idToken: { sub: 'user-1', sid: 'sid-1' },
      userInfoToken: { sub: 'user-1', sin: '900000001' },
      accessToken: 'old-access',
      refreshToken: 'old-refresh',
      authTime: FIXED_NOW_MS - 300_000,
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
    expect(session.save).toHaveBeenCalledBefore(releaseSpy);
  });

  it('coalesces concurrent same-instance refreshes, detaches distinct waiter handles on reauth_required, and returns transient_failure when another instance holds the lock', async () => {
    vi.useFakeTimers({ now: FIXED_NOW });
    const { authClient, refreshLock, service } = createService();

    let resolveRefresh!: (value: Result.Result<{ accessToken: string; refreshToken: string }, never>) => void;
    const refreshPromise = new Promise<Result.Result<{ accessToken: string; refreshToken: string }, never>>((resolve) => {
      resolveRefresh = resolve;
    });
    authClient.refreshSession.mockImplementationOnce(async () => await refreshPromise);

    const { session: samePodSession } = createSession({
      idToken: { sub: 'user-1', sid: 'sid-1' },
      userInfoToken: { sub: 'user-1', sin: '900000001' },
      refreshToken: 'single-use-refresh',
      authCeilingAt: FIXED_NOW_MS + 3_600_000,
    });

    const first = service.extendSession(samePodSession);
    const second = service.extendSession(samePodSession);
    resolveRefresh(Result.succeed({ accessToken: 'new-access', refreshToken: 'new-refresh' }));

    await expect(Promise.all([first, second])).resolves.toEqual(['extended', 'extended']);
    expect(authClient.refreshSession).toHaveBeenCalledOnce();

    // Two distinct request wrappers coalescing on invalid_grant: waiter must detach its stale handle so Express rolling does not re-emit the old cookie.
    let resolveInvalidGrant!: (value: Result.Result<never, RefreshTokenInvalidGrantError>) => void;
    const invalidGrantPromise = new Promise<Result.Result<never, RefreshTokenInvalidGrantError>>((resolve) => {
      resolveInvalidGrant = resolve;
    });
    authClient.refreshSession.mockImplementationOnce(async () => await invalidGrantPromise);

    const reqA = createSession({ idToken: { sub: 'user-1' }, userInfoToken: { sub: 'user-1', sin: '900000001' }, refreshToken: 'rt-a', authCeilingAt: FIXED_NOW_MS + 3_600_000 }, 'sess-coalesce');
    const reqB = createSession({ idToken: { sub: 'user-1' }, userInfoToken: { sub: 'user-1', sin: '900000001' }, refreshToken: 'rt-a', authCeilingAt: FIXED_NOW_MS + 3_600_000 }, 'sess-coalesce');
    const pA = service.extendSession(reqA.session);
    const pB = service.extendSession(reqB.session);
    resolveInvalidGrant(Result.fail(new RefreshTokenInvalidGrantError()));

    await expect(Promise.all([pA, pB])).resolves.toEqual(['reauth_required', 'reauth_required']);
    expect(reqA.session.regenerate).toHaveBeenCalledOnce();
    expect(reqA.session.destroy).not.toHaveBeenCalled();
    expect(reqB.session.destroy).toHaveBeenCalledOnce();

    const owner = refreshLock.tryAcquire('sess-other', 30_000);
    expect(owner).toBeDefined();

    const { session: crossPodSession } = createSession(
      {
        idToken: { sub: 'user-1', sid: 'sid-1' },
        userInfoToken: { sub: 'user-1', sin: '900000001' },
        refreshToken: 'single-use-refresh',
        authCeilingAt: FIXED_NOW_MS + 3_600_000,
      },
      'sess-other',
    );

    await expect(service.extendSession(crossPodSession)).resolves.toBe('transient_failure');
    expect(authClient.refreshSession).toHaveBeenCalledTimes(2);
  });

  it('reloads under lock and skips duplicate refresh when another request already rotated the refresh token', async () => {
    vi.useFakeTimers({ now: FIXED_NOW });
    const { authClient, service } = createService();
    const { session, store } = createSession({
      idToken: { sub: 'user-1', sid: 'sid-1' },
      userInfoToken: { sub: 'user-1', sin: '900000001' },
      refreshToken: 'rt-1',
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

  it('destroys session immediately on fatal OAuth or identity integrity failures during refresh', async () => {
    vi.useFakeTimers({ now: FIXED_NOW });
    const { authClient, service } = createService();
    authClient.refreshSession.mockResolvedValueOnce(Result.fail(new RefreshTokenFailedError({ reason: 'id_token_subject_mismatch', fatal: true })));

    const subjectMismatch = createSession({
      idToken: { sub: 'user-1' },
      userInfoToken: { sub: 'user-1', sin: '900000001' },
      refreshToken: 'refresh-1',
      idTokenExpiresAt: FIXED_NOW_MS + 300_000,
      authCeilingAt: FIXED_NOW_MS + 3_600_000,
    });

    await expect(service.extendSession(subjectMismatch.session)).resolves.toBe('expired');
    expect(subjectMismatch.session.destroy).toHaveBeenCalledOnce();

    authClient.refreshSession.mockResolvedValueOnce(Result.fail(new RefreshTokenFailedError({ reason: 'invalid_request', fatal: true })));

    const fatalOAuth = createSession(
      {
        idToken: { sub: 'user-1' },
        userInfoToken: { sub: 'user-1', sin: '900000001' },
        refreshToken: 'refresh-2',
        idTokenExpiresAt: FIXED_NOW_MS + 300_000,
        authCeilingAt: FIXED_NOW_MS + 3_600_000,
      },
      'sess-2',
    );

    await expect(service.extendSession(fatalOAuth.session)).resolves.toBe('expired');
    expect(fatalOAuth.session.destroy).toHaveBeenCalledOnce();
  });

  it('clears local session and sets authOmitMaxAge=true on RefreshTokenInvalidGrantError', async () => {
    vi.useFakeTimers({ now: FIXED_NOW });
    const { authClient, service } = createService();
    const { session, store } = createSession({
      idToken: { sub: 'user-1', sid: 'sid-1' },
      userInfoToken: { sub: 'user-1', sin: '900000001' },
      refreshToken: 'revoked-refresh',
      authCeilingAt: FIXED_NOW_MS + 3_600_000,
    });

    authClient.refreshSession.mockResolvedValue(Result.fail(new RefreshTokenInvalidGrantError()));

    await expect(service.extendSession(session)).resolves.toBe('reauth_required');
    expect(session.regenerate).toHaveBeenCalledExactlyOnceWith({ preserveOriginalId: false });
    expect(store.get('authOmitMaxAge')).toBe(true);
    expect(session.save).toHaveBeenCalledOnce();
  });

  it('destroys local session and returns expired when authCeilingAt is exceeded before calling provider', async () => {
    vi.useFakeTimers({ now: FIXED_NOW });
    const { authClient, service } = createService();

    const ceilingHit = createSession({
      idToken: { sub: 'user-1' },
      userInfoToken: { sub: 'user-1', sin: '900000001' },
      refreshToken: 'valid-refresh',
      authCeilingAt: FIXED_NOW_MS,
    });

    await expect(service.extendSession(ceilingHit.session)).resolves.toBe('expired');
    expect(ceilingHit.session.destroy).toHaveBeenCalledOnce();
    expect(authClient.refreshSession).not.toHaveBeenCalled();
  });

  it('preserves session and returns transient_failure on transient refresh errors when ID token is still valid, and expires when ID token is already expired', async () => {
    vi.useFakeTimers({ now: FIXED_NOW });
    const { authClient, service } = createService();
    authClient.refreshSession.mockResolvedValue(Result.fail(new RefreshTokenFailedError({ reason: 'temporarily_unavailable', fatal: false })));

    const stillLive = createSession({
      idToken: { sub: 'user-1' },
      userInfoToken: { sub: 'user-1', sin: '900000001' },
      refreshToken: 'refresh-1',
      accessTokenExpiresAt: FIXED_NOW_MS + 120_000,
      idTokenExpiresAt: FIXED_NOW_MS + 300_000,
      authCeilingAt: FIXED_NOW_MS + 3_600_000,
    });
    await expect(service.extendSession(stillLive.session)).resolves.toBe('transient_failure');
    expect(stillLive.session.destroy).not.toHaveBeenCalled();
    expect(stillLive.session.save).not.toHaveBeenCalled();

    const alreadyExpired = createSession(
      {
        idToken: { sub: 'user-1' },
        userInfoToken: { sub: 'user-1', sin: '900000001' },
        refreshToken: 'refresh-1',
        idTokenExpiresAt: FIXED_NOW_MS - 1000,
        authCeilingAt: FIXED_NOW_MS + 3_600_000,
      },
      'sess-expired',
    );
    await expect(service.extendSession(alreadyExpired.session)).resolves.toBe('expired');
    expect(alreadyExpired.session.destroy).toHaveBeenCalledOnce();
  });

  it('clears consumed refreshToken when refresh response omits a rotated refresh_token', async () => {
    vi.useFakeTimers({ now: FIXED_NOW });
    const { authClient, service } = createService();
    const { session, store } = createSession({
      idToken: { sub: 'user-1', sid: 'sid-1' },
      userInfoToken: { sub: 'user-1', sin: '900000001' },
      refreshToken: 'spent-refresh',
      idTokenExpiresAt: FIXED_NOW_MS + 300_000,
      authCeilingAt: FIXED_NOW_MS + 3_600_000,
    });

    authClient.refreshSession.mockResolvedValue(Result.succeed({ accessToken: 'new-access', idTokenExpiresAt: FIXED_NOW_MS + 3_600_000 }));

    await expect(service.extendSession(session)).resolves.toBe('extended');
    expect(store.has('refreshToken')).toBe(false);
  });

  it('does not resurrect a session revoked by back-channel logout while refresh is in flight', async () => {
    vi.useFakeTimers({ now: FIXED_NOW });
    const { authClient, authSessionIndex, service } = createService();
    let revoked = false;
    authSessionIndex.isSessionRevoked = vi.fn(async () => await Promise.resolve(revoked));

    const { session } = createSession({
      idToken: { sub: 'user-1', sid: 'sid-1' },
      userInfoToken: { sub: 'user-1', sin: '900000001' },
      refreshToken: 'old-refresh',
      idTokenExpiresAt: FIXED_NOW_MS + 300_000,
      authCeilingAt: FIXED_NOW_MS + 3_600_000,
    });

    authClient.refreshSession.mockImplementation(async () => {
      revoked = true;
      return await Promise.resolve(Result.succeed({ accessToken: 'new-access', refreshToken: 'new-refresh' }));
    });

    await expect(service.extendSession(session)).resolves.toBe('expired');
    expect(session.save).not.toHaveBeenCalled();

    // If the post-save revocation check itself fails due to a store error, fail closed and destroy the session.
    let checks = 0;
    authSessionIndex.isSessionRevoked = vi.fn(async () => {
      checks += 1;

      if (checks === 3) {
        throw new Error('redis down');
      }

      return await Promise.resolve(false);
    });
    const postSaveFail = createSession(
      {
        idToken: { sub: 'user-1', sid: 'sid-1' },
        userInfoToken: { sub: 'user-1', sin: '900000001' },
        refreshToken: 'old-refresh',
        idTokenExpiresAt: FIXED_NOW_MS + 300_000,
        authCeilingAt: FIXED_NOW_MS + 3_600_000,
      },
      'sess-post-save-fail',
    );
    await expect(service.extendSession(postSaveFail.session)).resolves.toBe('expired');
    expect(postSaveFail.session.destroy).toHaveBeenCalledOnce();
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
