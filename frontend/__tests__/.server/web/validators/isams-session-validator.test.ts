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

function createValidator(provider: 'isams' | 'raoidc' = 'isams') {
  const authSessionIndex = mock<AuthSessionIndex>();
  authSessionIndex.touchSession.mockResolvedValue(undefined);
  const validator = new IsamsSessionValidator({ AUTH_PROVIDER: provider }, authSessionIndex);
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
