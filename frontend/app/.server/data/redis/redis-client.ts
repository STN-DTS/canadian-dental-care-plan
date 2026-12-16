import { invariant } from '@dts-stn/invariant';
import { ATTR_ERROR_TYPE, ATTR_SERVER_ADDRESS, ATTR_SERVER_PORT } from '@opentelemetry/semantic-conventions';
import { Redacted } from 'effect';
import { createClient, createSentinel } from 'redis';
import type { RedisClientType, RedisSentinelType } from 'redis';

import type { ServerConfig } from '~/.server/configs';
import { redisErrorType } from '~/.server/data/redis/redis-error-type';
import { createLogger } from '~/.server/logging';
import { ATTR_CDCP_ERROR_CODE, ATTR_CDCP_RETRY_COUNT, ATTR_CDCP_RETRY_DELAY_MS } from '~/.server/logging/log-attributes';
import { runOutsideRequestContext } from '~/.server/middlewares/context-storage';
import { getEnv } from '~/.server/utils/env-utils';
import { deleteSingleton, hasSingleton, singleton } from '~/.server/utils/instance-registry';
import { findOperationalErrorCode } from '~/instrumentation/operational-error-type';

export type RedisClient = RedisClientType | RedisSentinelType;

/**
 * Retrieves the singleton Redis client instance.
 * Chooses between standalone or sentinel configuration based on environment variables
 * and runs lazy client creation and connection detached via {@link runOutsideRequestContext}
 * so long-lived sockets, event listeners, and Sentinel timers do not capture a request's
 * `AsyncLocalStorage` or OpenTelemetry context.
 *
 * @returns The connected Redis client instance.
 */
export async function getRedisClient(): Promise<RedisClient> {
  return await runOutsideRequestContext(async () => {
    const log = createLogger('redis-client/getRedisClient');
    const client = singleton('redisClient', () => {
      const serverConfig = getEnv();

      if (serverConfig.REDIS_SENTINEL_NAME) {
        log.info('Using Redis Sentinel configuration');
        return createRedisSentinelClient(serverConfig);
      }

      log.info('Using standalone Redis configuration');
      return createRedisClient(serverConfig);
    });

    if (!client.isOpen) {
      log.debug('Connecting to Redis...');
      await client.connect();
      log.info('Redis client connected');
    }

    return client;
  });
}

/**
 * Gracefully closes the singleton Redis client if it has been created and opened.
 */
export async function closeRedisClient(): Promise<void> {
  if (!hasSingleton('redisClient')) {
    return;
  }

  const log = createLogger('redis-client/closeRedisClient');
  const client = singleton('redisClient');

  try {
    if (client.isOpen) {
      log.info('Closing Redis client');
      await client.close();
      log.info('Redis client closed');
    }
  } finally {
    deleteSingleton('redisClient');
  }
}

/**
 * Configuration required for a standalone Redis client.
 * Only the specified properties from ServerConfig are used.
 */
type RedisStandaloneClientServerConfig = Pick<
  ServerConfig,
  | 'REDIS_COMMAND_TIMEOUT_SECONDS' //
  | 'REDIS_STANDALONE_HOST'
  | 'REDIS_STANDALONE_PORT'
  | 'REDIS_USERNAME'
  | 'REDIS_PASSWORD'
>;

/**
 * Creates and configures a standalone Redis client with logging and reconnection strategy.
 *
 * @param config - Standalone Redis configuration.
 * @returns The configured Redis client instance.
 */
function createRedisClient(config: RedisStandaloneClientServerConfig): RedisClientType {
  const log = createLogger('redis-client/createRedisClient');
  log.info('Initializing standalone Redis client');

  const client = createClient({
    url: `redis://${config.REDIS_STANDALONE_HOST}:${config.REDIS_STANDALONE_PORT}`,
    username: config.REDIS_USERNAME,
    password: config.REDIS_PASSWORD && Redacted.value(config.REDIS_PASSWORD),
    commandOptions: {
      timeout: config.REDIS_COMMAND_TIMEOUT_SECONDS * 1000,
    },
    socket: {
      reconnectStrategy: exponentialBackoffReconnectionStrategy,
    },
  });

  log.debug('Registering event handlers for standalone Redis client');
  client
    .on('connect', () => {
      log.info('Connecting to standalone Redis', { [ATTR_SERVER_ADDRESS]: config.REDIS_STANDALONE_HOST, [ATTR_SERVER_PORT]: config.REDIS_STANDALONE_PORT });
    })
    .on('ready', () => {
      log.info('Standalone Redis client is ready');
    })
    .on('reconnecting', () => {
      log.debug('Reconnecting to standalone Redis', { [ATTR_SERVER_ADDRESS]: config.REDIS_STANDALONE_HOST, [ATTR_SERVER_PORT]: config.REDIS_STANDALONE_PORT });
    })
    .on('error', (error: unknown) => {
      const code = findOperationalErrorCode(error);
      log.error(error, { [ATTR_ERROR_TYPE]: redisErrorType(error), ...(code && { [ATTR_CDCP_ERROR_CODE]: code }), [ATTR_SERVER_ADDRESS]: config.REDIS_STANDALONE_HOST, [ATTR_SERVER_PORT]: config.REDIS_STANDALONE_PORT });
    });

  return client as RedisClientType;
}

/**
 * Configuration required for a Redis Sentinel client.
 * Only the specified properties from ServerConfig are used.
 */
type RedisSentinelClientServerConfig = Pick<
  ServerConfig,
  'REDIS_COMMAND_TIMEOUT_SECONDS' | 'REDIS_SENTINEL_NAME' | 'REDIS_SENTINEL_HOST' | 'REDIS_SENTINEL_PORT' | 'REDIS_SENTINEL_USERNAME' | 'REDIS_SENTINEL_PASSWORD' | 'REDIS_USERNAME' | 'REDIS_PASSWORD'
>;

/**
 * Creates and configures a Redis Sentinel client with logging and reconnection strategy.
 * Validates required sentinel configuration values.
 *
 * @param config - Sentinel Redis configuration.
 * @returns The configured Redis Sentinel client instance.
 */
function createRedisSentinelClient(config: RedisSentinelClientServerConfig): RedisSentinelType {
  const log = createLogger('redis-client/createRedisSentinelClient');
  log.info('Initializing Redis Sentinel client');

  log.debug('Validating Redis Sentinel configuration');
  invariant(config.REDIS_SENTINEL_NAME, 'REDIS_SENTINEL_NAME must be defined');
  invariant(config.REDIS_SENTINEL_HOST, 'REDIS_SENTINEL_HOST must be defined');

  const sentinel = createSentinel({
    name: config.REDIS_SENTINEL_NAME,
    // Exceeds @redis/client's ~16 s #connect() retry window (16 rediscovers * 1 s) so periodic
    // scans do not coalesce onto an active reconnect and double-emit "None of the sentinels are
    // available". Real failovers still trigger immediately via Sentinel pub/sub and command retries.
    scanInterval: 30_000,
    sentinelRootNodes: [
      {
        host: config.REDIS_SENTINEL_HOST,
        port: config.REDIS_SENTINEL_PORT,
      },
    ],
    sentinelClientOptions: {
      username: config.REDIS_SENTINEL_USERNAME,
      password: config.REDIS_SENTINEL_PASSWORD && Redacted.value(config.REDIS_SENTINEL_PASSWORD),
    },
    commandOptions: {
      timeout: config.REDIS_COMMAND_TIMEOUT_SECONDS * 1000,
    },
    nodeClientOptions: {
      username: config.REDIS_USERNAME,
      password: config.REDIS_PASSWORD && Redacted.value(config.REDIS_PASSWORD),

      socket: {
        reconnectStrategy: exponentialBackoffReconnectionStrategy,
      },
    },
  });

  log.debug('Registering event handlers for Redis Sentinel client');
  sentinel
    .on('connect', () => {
      log.info('Connecting to Redis Sentinel', { [ATTR_SERVER_ADDRESS]: config.REDIS_SENTINEL_HOST, [ATTR_SERVER_PORT]: config.REDIS_SENTINEL_PORT });
    })
    .on('ready', () => {
      log.info('Redis Sentinel client is ready');
    })
    .on('reconnecting', () => {
      log.debug('Reconnecting to Redis Sentinel', { [ATTR_SERVER_ADDRESS]: config.REDIS_SENTINEL_HOST, [ATTR_SERVER_PORT]: config.REDIS_SENTINEL_PORT });
    })
    .on('topology-change', (event: { type?: string; node?: { host?: string; port?: number } }) => {
      const nodeAttrs = event.node?.host ? { [ATTR_SERVER_ADDRESS]: event.node.host, ...(event.node.port !== undefined && { [ATTR_SERVER_PORT]: event.node.port }) } : undefined;

      switch (event.type) {
        case 'MASTER_CHANGE':
          log.info('Redis Sentinel primary changed', nodeAttrs);
          break;
        case 'SENTINEL_CHANGE':
          log.info('Redis Sentinel node changed', nodeAttrs);
          break;
        case 'REPLICA_ADD':
          log.info('Redis Sentinel replica added', nodeAttrs);
          break;
        case 'REPLICA_REMOVE':
          log.info('Redis Sentinel replica removed', nodeAttrs);
          break;
        default:
          // Routine scanInterval checks against a Kubernetes Service seed round-robin across
          // Sentinels and emit SENTINE_LIST_CHANGE on each scan, so keep this at trace.
          log.trace('Redis Sentinel topology changed');
          break;
      }
    })
    .on('client-error', (event: { type?: string; node?: { host?: string; port?: number }; error?: unknown }) => {
      const code = findOperationalErrorCode(event.error);
      const nodeAttrs = event.node?.host
        ? { [ATTR_SERVER_ADDRESS]: event.node.host, ...(event.node.port !== undefined && { [ATTR_SERVER_PORT]: event.node.port }) }
        : { [ATTR_SERVER_ADDRESS]: config.REDIS_SENTINEL_HOST, [ATTR_SERVER_PORT]: config.REDIS_SENTINEL_PORT };
      log.warn(event.error, { [ATTR_ERROR_TYPE]: redisErrorType(event.error), ...(code && { [ATTR_CDCP_ERROR_CODE]: code }), ...nodeAttrs });
    })
    .on('error', (error: unknown) => {
      // @redis/client's observe() emits a stringified "obseve client error: ..." event (upstream
      // typo) immediately before re-emitting the underlying Error instance; skip the duplicate.
      if (typeof error === 'string' && (error.startsWith('obseve client error:') || error.startsWith('observe client error:'))) {
        return;
      }

      const code = findOperationalErrorCode(error);
      log.error(error, { [ATTR_ERROR_TYPE]: redisErrorType(error), ...(code && { [ATTR_CDCP_ERROR_CODE]: code }), [ATTR_SERVER_ADDRESS]: config.REDIS_SENTINEL_HOST, [ATTR_SERVER_PORT]: config.REDIS_SENTINEL_PORT });
    });

  return sentinel as RedisSentinelType;
}

/**
 * Implements a custom exponential backoff reconnection strategy for Redis clients.
 * Adds random jitter to avoid thundering herd problems.
 *
 * @param retries - The number of consecutive failed connection attempts.
 * @returns The delay in milliseconds before the next reconnection attempt.
 *
 * @see https://github.com/redis/docs/blob/5e1b0aad58aedd24a7f93aba58502b4a27e67c32/content/develop/clients/nodejs/connect.md?plain=1#L312
 */
function exponentialBackoffReconnectionStrategy(retries: number): number {
  const log = createLogger('redis-client/reconnectionStrategy');
  // Generate a random jitter between 0 – 100 ms:
  const jitter = Math.floor(Math.random() * 100);

  // Delay is an exponential backoff, (2^retries) * 50 ms, with a
  // maximum value of 3000 ms:
  const delay = Math.min(Math.pow(2, retries) * 50, 3000);

  const retryIn = delay + jitter;
  log.debug('Redis reconnection scheduled', { [ATTR_CDCP_RETRY_COUNT]: retries, [ATTR_CDCP_RETRY_DELAY_MS]: retryIn });
  return retryIn;
}
