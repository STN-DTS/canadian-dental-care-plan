import { Option } from 'effect';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { AuthIdToken, AuthUserInfo } from '~/.server/auth/auth-contracts';
import type { AuthSessionIndex } from '~/.server/auth/auth-session-index';
import type { Session } from '~/.server/web/session';
import { IsamsSessionValidator } from '~/.server/web/validators/isams-session-validator';

const idToken: AuthIdToken = { sid: 'synthetic-sid', sub: 'synthetic-sub' };
const userInfoToken: AuthUserInfo = { sub: 'synthetic-sub', sin: '900000001' };

function createSession(values: Record<string, unknown>) {
  const session = mock<Session>({ id: 'session-id' });
  session.find.mockImplementation(((key: string) => (key in values ? Option.some(values[key]) : Option.none())) as Session['find']);
  return session;
}

function createValidator(provider: 'isams' | 'raoidc' = 'isams', sessionExpiresSeconds = 1200) {
  const authSessionIndex = mock<AuthSessionIndex>();
  authSessionIndex.touchSession.mockResolvedValue(undefined);
  const validator = new IsamsSessionValidator({ AUTH_PROVIDER: provider, SESSION_EXPIRES_SECONDS: sessionExpiresSeconds }, authSessionIndex);
  return { authSessionIndex, validator };
}

describe('IsamsSessionValidator', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('rejects validation when AUTH_PROVIDER is not isams', async () => {
    const { validator } = createValidator('raoidc');
    const session = createSession({ idToken, userInfoToken, accessToken: 'synthetic-access-token' });

    await expect(validator.validateAuthSession({ session })).resolves.toMatchObject({ isValid: false });
  });

  it('accepts a valid authenticated iSAMS session with a non-expired access token', async () => {
    vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z').epochMilliseconds });
    const { authSessionIndex, validator } = createValidator('isams');
    const now = Temporal.Now.instant().epochMilliseconds;
    const session = createSession({
      idToken,
      userInfoToken,
      accessToken: 'synthetic-access-token',
      accessTokenExpiresAt: Temporal.Instant.from('2026-07-01T00:05:00Z').epochMilliseconds,
      authSessionIndexTouchedAt: now,
    });

    await expect(validator.validateAuthSession({ session })).resolves.toEqual({ isValid: true });
    expect(authSessionIndex.touchSession).not.toHaveBeenCalled();
    expect(session.set).toHaveBeenCalledWith('authLastActivityAt', now);

    // Recent activity within 60s skips rewriting authLastActivityAt so Express keeps resave: false untouched.
    const recentSession = createSession({
      idToken,
      userInfoToken,
      accessToken: 'synthetic-access-token',
      accessTokenExpiresAt: Temporal.Instant.from('2026-07-01T00:05:00Z').epochMilliseconds,
      authLastActivityAt: now - 30_000,
      authSessionIndexTouchedAt: now,
    });
    await expect(validator.validateAuthSession({ session: recentSession })).resolves.toEqual({ isValid: true });
    expect(recentSession.set).not.toHaveBeenCalled();
  });

  it('rejects a session when idle timeout, idTokenExpiresAt, or authCeilingAt is exceeded', async () => {
    const now = Temporal.Instant.from('2026-07-01T01:00:00Z').epochMilliseconds;
    vi.useFakeTimers({ now });
    const { validator } = createValidator('isams', 1200);

    // Tier 1: idle timeout exceeded (> 1200s since lastActivityAt).
    const idleSession = createSession({
      idToken,
      userInfoToken,
      accessToken: 'synthetic-access-token',
      authLastActivityAt: now - 1201 * 1000,
    });
    await expect(validator.validateAuthSession({ session: idleSession })).resolves.toMatchObject({ isValid: false });

    // Tier 2: stored idTokenExpiresAt expired.
    const expiredIdTokenSession = createSession({
      idToken,
      userInfoToken,
      accessToken: 'synthetic-access-token',
      authLastActivityAt: now - 60 * 1000,
      idTokenExpiresAt: now,
    });
    await expect(validator.validateAuthSession({ session: expiredIdTokenSession })).resolves.toMatchObject({ isValid: false });

    // Tier 3: immutable authCeilingAt reached even when activity and tokens are fresh.
    const ceilingReachedSession = createSession({
      idToken,
      userInfoToken,
      accessToken: 'synthetic-access-token',
      accessTokenExpiresAt: now + 600 * 1000,
      idTokenExpiresAt: now + 600 * 1000,
      authLastActivityAt: now - 10 * 1000,
      authCeilingAt: now,
    });
    await expect(validator.validateAuthSession({ session: ceilingReachedSession })).resolves.toMatchObject({ isValid: false });
  });

  it('refreshes the back-channel logout index TTL when more than 15 minutes elapsed since last touch', async () => {
    vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:20:00Z').epochMilliseconds });
    const { authSessionIndex, validator } = createValidator('isams');
    const now = Temporal.Now.instant().epochMilliseconds;
    const session = createSession({
      idToken,
      userInfoToken,
      accessToken: 'synthetic-access-token',
      accessTokenExpiresAt: Temporal.Instant.from('2026-07-01T01:00:00Z').epochMilliseconds,
      authSessionIndexTouchedAt: Temporal.Instant.from('2026-07-01T00:00:00Z').epochMilliseconds,
    });

    await expect(validator.validateAuthSession({ session })).resolves.toEqual({ isValid: true });
    expect(authSessionIndex.touchSession).toHaveBeenCalledExactlyOnceWith({
      sessionId: 'session-id',
      sub: 'synthetic-sub',
      sid: 'synthetic-sid',
    });
    expect(session.set).toHaveBeenCalledWith('authSessionIndexTouchedAt', now);
  });

  it('accepts a mocked stub-login user without an access token', async () => {
    const { validator } = createValidator('isams');
    const session = createSession({
      idToken,
      userInfoToken: { ...userInfoToken, mocked: true },
    });

    await expect(validator.validateAuthSession({ session })).resolves.toEqual({ isValid: true });
  });

  it.each([
    ['missing idToken', { userInfoToken, accessToken: 'synthetic-access-token' }],
    ['missing userInfoToken', { idToken, accessToken: 'synthetic-access-token' }],
    ['mismatched subjects', { idToken, userInfoToken: { sub: 'other-sub', sin: '900000001' }, accessToken: 'synthetic-access-token' }],
    ['missing SIN', { idToken, userInfoToken: { sub: 'synthetic-sub' }, accessToken: 'synthetic-access-token' }],
    ['missing accessToken', { idToken, userInfoToken }],
  ])('rejects a session with %s', async (_label, values) => {
    const { validator } = createValidator('isams');
    const session = createSession(values);

    await expect(validator.validateAuthSession({ session })).resolves.toMatchObject({ isValid: false });
  });

  it('rejects a session whose access token has expired', async () => {
    vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:05:00Z').epochMilliseconds });
    const { validator } = createValidator('isams');
    const session = createSession({
      idToken,
      userInfoToken,
      accessToken: 'synthetic-access-token',
      accessTokenExpiresAt: Temporal.Instant.from('2026-07-01T00:05:00Z').epochMilliseconds,
    });

    await expect(validator.validateAuthSession({ session })).resolves.toMatchObject({ isValid: false });
  });
});
