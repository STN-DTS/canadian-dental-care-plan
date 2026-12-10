import type { IncrementResponse, Options, Store } from 'express-rate-limit';

import { getRedisClient } from '~/.server/data/redis/redis-client';
import type { RedisClient } from '~/.server/data/redis/redis-client';

const RATE_LIMIT_SEGMENT = 'RATE_LIMIT';

const INCREMENT_WINDOW_LUA = `
local hits = redis.call("INCR", KEYS[1])
if hits == 1 then
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
end
local pttl = redis.call("PTTL", KEYS[1])
if pttl < 0 then
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
  pttl = tonumber(ARGV[1])
end
return { hits, pttl }
`;

/**
 * Distributed `express-rate-limit` {@link Store} backed by CDCP's shared Redis client
 * (supporting both standalone Redis and Redis Sentinel).
 */
export class RedisRateLimitStore implements Store {
  readonly localKeys = false;
  readonly prefix: string;
  private windowMs = 60_000;
  private readonly getClient: () => Promise<RedisClient>;

  constructor(keyPrefix: string, getClient: () => Promise<RedisClient> = getRedisClient) {
    const baseNamespace = keyPrefix.replace(/:+$/, '') || 'SESSION';
    this.prefix = `${baseNamespace}:${RATE_LIMIT_SEGMENT}:`;
    this.getClient = getClient;
  }

  init(options: Options): void {
    this.windowMs = options.windowMs;
  }

  async increment(key: string): Promise<IncrementResponse> {
    const client = await this.getClient();
    const reply = (await client.eval(INCREMENT_WINDOW_LUA, {
      keys: [`${this.prefix}${key}`],
      arguments: [String(this.windowMs)],
    })) as [number, number];

    const totalHits = Number(reply[0]);
    const remainingMs = Math.max(0, Number(reply[1]));
    const resetTime = new Date(Temporal.Now.instant().epochMilliseconds + remainingMs);

    return { totalHits, resetTime };
  }

  async decrement(key: string): Promise<void> {
    const client = await this.getClient();
    await client.decr(`${this.prefix}${key}`);
  }

  async resetKey(key: string): Promise<void> {
    const client = await this.getClient();
    await client.del(`${this.prefix}${key}`);
  }
}
