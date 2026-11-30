import { Writable } from 'node:stream';
import { createClient, createSentinel } from 'redis';
import { createLogger, format, transports } from 'winston';

import { getOrSet } from '~/.server/caching/cache';
import { closeGlobalCaches, globalCache } from '~/.server/caching/global-cache';
import { winstonLogLevel } from '~/.server/logging/log-levels';
import { setSingleton } from '~/.server/utils/instance-registry';

type Command = {
  id: number;
  op: 'get' | 'set' | 'delete' | 'clear' | 'getOrSet' | 'calls' | 'disconnectPublisher' | 'reconnectPublisher' | 'shutdown';
  key?: string;
  value?: string;
  ttl?: number;
};

const redisUrl = process.env.CACHE_TEST_REDIS_URL;
const prefix = process.env.CACHE_TEST_PREFIX;

if (!redisUrl || !prefix) {
  throw new Error('Redis integration test configuration is required.');
}

const sink = new Writable({
  write(chunk: Buffer, _encoding, callback) {
    process.send?.({ kind: 'log', message: chunk.toString() });
    callback();
  },
});
const logger = setSingleton(
  'winstonLogger',
  createLogger({
    level: 'trace',
    levels: winstonLogLevel,
    format: format.json(),
    transports: [new transports.Stream({ stream: sink })],
  }),
);
const client =
  process.env.CACHE_TEST_USE_SENTINEL === 'true'
    ? createSentinel({
        name: 'cdcp-cache-test',
        sentinelRootNodes: [{ host: '127.0.0.1', port: Number(process.env.CACHE_TEST_REDIS_SENTINEL_PORT) }],
        scanInterval: 10_000,
        passthroughClientErrorEvents: true,
        nodeClientOptions: { socket: { reconnectStrategy: () => 200 } },
        commandOptions: { timeout: 500 },
      })
    : createClient({ url: redisUrl, socket: { reconnectStrategy: () => 200 }, commandOptions: { timeout: 500 } });
client.on('error', () => logger.error('Test Redis connection failed'));
await client.connect();
setSingleton('redisClient', client);
process.env.OTEL_SERVICE_NAME = 'cache-test';
process.env.OTEL_ENVIRONMENT = prefix;
process.env.BUILD_VERSION = process.env.CACHE_TEST_BUILD_VERSION ?? '1.0.0';
const cache = globalCache('POD_TEST', { mode: 'shared', maxItems: 2 });
await cache.has({ key: 'ready' });
let calls = 0;

process.on('message', (command: Command) => {
  const handle = async () => {
    let result: unknown;
    const key = command.key ?? 'key';

    switch (command.op) {
      case 'get':
        result = await cache.get({ key });
        break;
      case 'set':
        result = await cache.set({ key, value: command.value, ttl: command.ttl ?? 60_000 });
        break;
      case 'delete':
        result = await cache.delete({ key });
        break;
      case 'clear':
        await cache.clear();
        break;
      case 'getOrSet':
        result = await getOrSet(cache, {
          key,
          ttl: command.ttl ?? 60_000,
          factory: async () => {
            calls++;
            await new Promise((resolve) => setTimeout(resolve, 20));
            return command.value;
          },
        });
        break;
      case 'calls':
        result = calls;
        break;
      case 'disconnectPublisher':
        await client.close();
        break;
      case 'reconnectPublisher':
        await client.connect();
        break;
      case 'shutdown':
        await closeGlobalCaches();

        if (client.isOpen) {
          await client.close();
        }

        process.send?.({ kind: 'response', id: command.id });
        process.disconnect?.();
        return;
    }

    process.send?.({ kind: 'response', id: command.id, result });
  };

  handle().catch(() => process.send?.({ kind: 'response', id: command.id, error: 'cache operation failed' }));
});
process.send?.({ kind: 'ready' });
