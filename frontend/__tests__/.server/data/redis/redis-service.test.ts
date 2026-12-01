import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getRedisClient } from '~/.server/data/redis/redis-client';
import { DefaultRedisService } from '~/.server/data/redis/redis-service';

vi.mock(import('~/.server/data/redis/redis-client'));

describe('DefaultRedisService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('get<T>', () => {
    it('should return correct parsed value', async () => {
      vi.mocked(getRedisClient, { partial: true }).mockResolvedValueOnce({
        get: async () => await Promise.resolve(JSON.stringify({ name: 'John Doe' })),
      });

      const redisService = new DefaultRedisService();
      const actual = await redisService.get<{ name: string }>('key');

      expect(actual).toEqual({ name: 'John Doe' });
    });

    it('should null if no value found', async () => {
      vi.mocked(getRedisClient, { partial: true }).mockResolvedValueOnce({
        get: async () => await Promise.resolve(null),
      });

      const redisService = new DefaultRedisService();
      const actual = await redisService.get<{ name: string }>('key');

      expect(actual).toEqual(null);
    });
  });

  describe('set', () => {
    it.each([
      { ttl: 600, expectedTtl: 600 },
      { ttl: 15.75, expectedTtl: 16 },
      { ttl: 0.001, expectedTtl: 1 },
    ])('writes JSON with $ttl seconds rounded up to $expectedTtl seconds', async ({ ttl, expectedTtl }) => {
      const setExMock = vi.fn().mockResolvedValue('OK');
      vi.mocked(getRedisClient, { partial: true }).mockResolvedValueOnce({
        setEx: setExMock,
      });

      const redisService = new DefaultRedisService();
      await expect(redisService.set('key', { name: 'John Doe' }, ttl)).resolves.toBe('OK');

      expect(setExMock).toHaveBeenCalledExactlyOnceWith('key', expectedTtl, JSON.stringify({ name: 'John Doe' }));
    });
  });

  describe('del', () => {
    it('should call redisClient.del()', async () => {
      const delMock = vi.fn();
      vi.mocked(getRedisClient, { partial: true }).mockResolvedValueOnce({
        del: delMock,
      });

      const redisService = new DefaultRedisService();
      await redisService.del('key');
      expect(delMock).toHaveBeenCalledWith('key');
    });
  });

  describe('ttl', () => {
    it('should call redisClient.ttl()', async () => {
      const ttlMock = vi.fn();
      vi.mocked(getRedisClient, { partial: true }).mockResolvedValueOnce({
        ttl: ttlMock,
      });

      const redisService = new DefaultRedisService();

      await redisService.ttl('key');
      expect(ttlMock).toHaveBeenCalledWith('key');
    });
  });
});
