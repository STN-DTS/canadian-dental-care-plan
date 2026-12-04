import { Cookie, MemoryStore } from 'express-session';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getRedisClient } from '~/.server/data/redis/redis-client';
import { createMemoryStore, createRedisStore } from '~/.server/express-server/session';

vi.mock(import('~/.server/data/redis/redis-client'));

beforeEach(() => {
  vi.mocked(getRedisClient).mockReset();
});

describe('createMemoryStore', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z').epochMilliseconds });
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('purges sessions with ISO-string cookie.expires when the 60s sweep runs', () => {
    const store = createMemoryStore();
    expect(store).toBeInstanceOf(MemoryStore);

    const expiredCookie = new Cookie();
    const liveCookie = new Cookie();
    const nowMs = Temporal.Now.instant().epochMilliseconds;
    (expiredCookie as unknown as { expires: string }).expires = Temporal.Instant.fromEpochMilliseconds(nowMs - 1000).toString();
    (liveCookie as unknown as { expires: string }).expires = Temporal.Instant.fromEpochMilliseconds(nowMs + 120_000).toString();

    vi.spyOn(store, 'all').mockImplementation((callback) => {
      callback(null, {
        'sid-expired': { cookie: expiredCookie },
        'sid-live': { cookie: liveCookie },
        'sid-session-cookie': { cookie: new Cookie() },
      });
    });
    const destroySpy = vi.spyOn(store, 'destroy').mockImplementation(() => {});

    vi.advanceTimersByTime(60_000);

    expect(destroySpy).toHaveBeenCalledExactlyOnceWith('sid-expired');
  });
});

describe('createRedisStore', () => {
  it.each([
    { lifetime: 15, expectedTtl: 16 },
    { lifetime: 15.5, expectedTtl: 17 },
    { lifetime: 0.001, expectedTtl: 1 },
    { lifetime: 1200, expectedTtl: 1260 },
  ])('writes and touches sessions with $lifetime seconds rounded up after drift allowance', async ({ lifetime, expectedTtl }) => {
    const set = vi.fn().mockResolvedValue('OK');
    const expire = vi.fn().mockResolvedValue(1);
    vi.mocked(getRedisClient, { partial: true }).mockResolvedValueOnce({ set, expire });
    const store = await createRedisStore({ SESSION_EXPIRES_SECONDS: lifetime, SESSION_KEY_PREFIX: 'SESSION_TEST:' });
    const session = { cookie: new Cookie() };

    await store.set('session', session);
    await store.touch('session', session);

    expect(set).toHaveBeenCalledExactlyOnceWith('SESSION_TEST:session', JSON.stringify(session), { expiration: { type: 'EX', value: expectedTtl } });
    expect(expire).toHaveBeenCalledExactlyOnceWith('SESSION_TEST:session', expectedTtl);
  });

  it.each([0, -0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_VALUE])('rejects invalid lifetime %s before connecting to Redis', async (lifetime) => {
    await expect(createRedisStore({ SESSION_EXPIRES_SECONDS: lifetime, SESSION_KEY_PREFIX: 'SESSION_TEST:' })).rejects.toThrow(RangeError);
    expect(getRedisClient).not.toHaveBeenCalled();
  });
});
