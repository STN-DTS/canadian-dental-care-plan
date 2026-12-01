import { Cookie } from 'express-session';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getRedisClient } from '~/.server/data/redis/redis-client';
import { createRedisStore } from '~/.server/express-server/session';

vi.mock(import('~/.server/data/redis/redis-client'));

beforeEach(() => {
  vi.mocked(getRedisClient).mockReset();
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
