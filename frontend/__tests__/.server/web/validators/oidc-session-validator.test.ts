import { Option } from 'effect';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { AuthIdToken, AuthUserInfo } from '~/.server/auth/auth-contracts';
import type { Session } from '~/.server/web/session';
import { OidcSessionValidator } from '~/.server/web/validators/oidc-session-validator';

const idToken: AuthIdToken = { sid: 'synthetic-sid', sub: 'synthetic-sub' };
const userInfoToken: AuthUserInfo = { sub: 'synthetic-sub', sin: '900000001' };

function createSession(values: Record<string, unknown>) {
  const session = mock<Session>({ id: 'session-id' });
  session.find.mockImplementation(((key: string) => (key in values ? Option.some(values[key]) : Option.none())) as Session['find']);
  session.destroy.mockResolvedValue(undefined);
  return session;
}

function createValidator(provider: 'isams' | 'raoidc' = 'isams') {
  return new OidcSessionValidator({ AUTH_PROVIDER: provider });
}

describe('OidcSessionValidator', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('rejects validation when AUTH_PROVIDER is not isams', async () => {
    const validator = createValidator('raoidc');
    const session = createSession({ idToken, userInfoToken, accessToken: 'synthetic-access-token' });

    await expect(validator.validateAuthSession({ session })).resolves.toMatchObject({ isValid: false });
  });

  it('accepts a valid authenticated iSAMS session without mutating the session blob (preserving Express resave: false)', async () => {
    vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z').epochMilliseconds });
    const validator = createValidator('isams');
    const session = createSession({
      idToken,
      userInfoToken,
      accessToken: 'synthetic-access-token',
      accessTokenExpiresAt: Temporal.Instant.from('2026-07-01T00:05:00Z').epochMilliseconds,
    });

    await expect(validator.validateAuthSession({ session })).resolves.toEqual({ isValid: true });
    expect(session.set).not.toHaveBeenCalled();
  });

  it('rejects and destroys a session when idTokenExpiresAt or authCeilingAt is exceeded', async () => {
    const now = Temporal.Instant.from('2026-07-01T01:00:00Z').epochMilliseconds;
    vi.useFakeTimers({ now });
    const validator = createValidator('isams');

    // Tier 2: stored idTokenExpiresAt expired.
    const expiredIdTokenSession = createSession({
      idToken,
      userInfoToken,
      accessToken: 'synthetic-access-token',
      idTokenExpiresAt: now,
    });
    await expect(validator.validateAuthSession({ session: expiredIdTokenSession })).resolves.toMatchObject({ isValid: false });
    expect(expiredIdTokenSession.destroy).toHaveBeenCalledOnce();

    // Tier 3: immutable authCeilingAt reached even when tokens are fresh.
    const ceilingReachedSession = createSession({
      idToken,
      userInfoToken,
      accessToken: 'synthetic-access-token',
      accessTokenExpiresAt: now + 600 * 1000,
      idTokenExpiresAt: now + 600 * 1000,
      authCeilingAt: now,
    });
    await expect(validator.validateAuthSession({ session: ceilingReachedSession })).resolves.toMatchObject({ isValid: false });
    expect(ceilingReachedSession.destroy).toHaveBeenCalledOnce();
  });

  it('accepts a mocked stub-login user without an access token', async () => {
    const validator = createValidator('isams');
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
    const validator = createValidator('isams');
    const session = createSession(values);

    await expect(validator.validateAuthSession({ session })).resolves.toMatchObject({ isValid: false });
  });

  it('keeps an active session valid when an unused access token expired but the ID token is still valid', async () => {
    vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:05:00Z').epochMilliseconds });
    const validator = createValidator('isams');
    const session = createSession({
      idToken,
      userInfoToken,
      accessToken: 'synthetic-access-token',
      accessTokenExpiresAt: Temporal.Instant.from('2026-07-01T00:05:00Z').epochMilliseconds,
      idTokenExpiresAt: Temporal.Instant.from('2026-07-01T12:00:00Z').epochMilliseconds,
    });

    await expect(validator.validateAuthSession({ session })).resolves.toEqual({ isValid: true });
    expect(session.destroy).not.toHaveBeenCalled();
  });
});
