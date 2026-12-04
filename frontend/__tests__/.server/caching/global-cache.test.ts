import { RouterContextProvider } from 'react-router';

import { BentoCache, bentostore } from 'bentocache';
import { memoryDriver } from 'bentocache/drivers/memory';
import type { CacheProvider } from 'bentocache/types';
import { Option } from 'effect';
import { EventEmitter } from 'node:events';
import { createClient } from 'redis';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { createBentoEventLogger } from '~/.server/caching/bento-events';
import { createBentoLogger } from '~/.server/caching/bento-logger';
import { cacheKey, getOrSet } from '~/.server/caching/cache';
import type { GlobalCache } from '~/.server/caching/cache';
import { DefaultCacheFactory } from '~/.server/caching/cache-factory';
import { closeGlobalCaches, createCacheProvider, globalCache } from '~/.server/caching/global-cache';
import type { GlobalCacheOptions } from '~/.server/caching/global-cache';
import { getGlobalCachePrefix } from '~/.server/caching/global-cache-config';
import { NodeRedisBus } from '~/.server/caching/node-redis-bus';
import { correlationIdContext, getCorrelationId } from '~/.server/context/correlation-context';
import type { Logger } from '~/.server/logging';
import { contextStorageMiddleware, findContext } from '~/.server/middlewares/context-storage';
import { throwAppError } from '~/.server/utils/error-utils';
import { deleteSingleton, hasSingleton, setSingleton } from '~/.server/utils/instance-registry';
import { AppError } from '~/errors/app-error';
import { ErrorCodes } from '~/errors/error-codes';

afterEach(async () => {
  await closeGlobalCaches();
  deleteSingleton('redisClient');
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('globalCache', () => {
  it('returns a branded application cache with shared identity and working lookups', async () => {
    const cacheFactory = new DefaultCacheFactory();
    const options = { mode: 'memory', maxItems: 1 } as const;
    const cache: GlobalCache = cacheFactory.getGlobalCache('BRANDED_TEST', options);
    const factory = vi.fn(() => 'value');

    expectTypeOf<CacheProvider>().not.toExtend<GlobalCache>();
    expectTypeOf<ReturnType<DefaultCacheFactory['getGlobalCache']>>().toEqualTypeOf<GlobalCache>();
    expect(cacheFactory.getGlobalCache('BRANDED_TEST', options)).toBe(cache);
    expect(await getOrSet(cache, { key: 'key', factory })).toBe('value');
    expect(await getOrSet(cache, { key: 'key', factory })).toBe('value');
    expect(factory).toHaveBeenCalledOnce();
  });

  it('routes routine factory diagnostics to trace without changing other log levels', () => {
    const logger = mock<Logger>();
    const bentoLogger = createBentoLogger(logger);
    const metadata = { key: 'private-key-canary' };

    bentoLogger.info(metadata, 'running factory');
    bentoLogger.info(metadata, 'running factory with hard timeout of 500ms');
    bentoLogger.info(metadata, 'factory success');
    bentoLogger.info('Other informational message');
    bentoLogger.warn('factory failed');

    expect(logger.trace.mock.calls).toEqual([['running factory'], ['running factory with hard timeout of 500ms'], ['factory success']]);
    expect(logger.info).toHaveBeenCalledExactlyOnceWith('Other informational message');
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith('factory failed');
    expect(JSON.stringify([logger.trace.mock.calls, logger.info.mock.calls, logger.warn.mock.calls])).not.toContain('private-key-canary');
  });

  it('omits internal cache operations while keeping cache outcomes at debug', async () => {
    const logger = mock<Logger>();
    const cache = await createCacheProvider('COUNTRY_SERVICE_ALL', 1, 'TEST', logger);
    const factory = vi.fn(() => 'countries');

    try {
      expect(await getOrSet(cache, { key: 'key', factory })).toBe('countries');
      expect(await getOrSet(cache, { key: 'key', factory })).toBe('countries');
      expect(factory).toHaveBeenCalledOnce();
      expect(logger.debug.mock.calls).toEqual([['BentoCache memory-only: entry write completed (store=COUNTRY_SERVICE_ALL, key=[redacted])']]);
      const output = JSON.stringify([logger.trace.mock.calls, logger.debug.mock.calls]);
      expect(output).not.toContain("'getOrSet' method called");
      expect(output).not.toContain('cache miss');
      expect(output).not.toContain('saving item');
      expect(output).not.toContain('cache hit');
    } finally {
      await cache.disconnect();
    }
  });

  it('escapes Redis glob characters in the environment-derived prefix', () => {
    vi.stubEnv('OTEL_SERVICE_NAME', 'api*blue');
    vi.stubEnv('OTEL_ENVIRONMENT', 'prod');
    vi.stubEnv('BUILD_VERSION', '1.2.3');
    expect(getGlobalCachePrefix()).toBe('GLOBAL_CACHE:api%2Ablue:prod:1.2.3');
  });

  it('keeps health local even when the application has a Redis singleton', async () => {
    const client = setSingleton('redisClient', createClient());
    const duplicate = vi.spyOn(client, 'duplicate');
    const cache = globalCache('HEALTH_TEST', { mode: 'memory', maxItems: 1 });
    const factory = vi.fn(() => true);
    await getOrSet(cache, { key: 'healthy', factory, ttl: 1000 });
    await getOrSet(cache, { key: 'healthy', factory, ttl: 1000 });
    expect(factory).toHaveBeenCalledOnce();
    expect(duplicate).not.toHaveBeenCalled();
  });

  it('uses memory for shared caches without creating a Redis singleton', async () => {
    expect(hasSingleton('redisClient')).toBe(false);
    const cache = globalCache('SHARED_MEMORY_TEST', { mode: 'shared', maxItems: 1 });
    const factory = vi.fn(() => 'local');
    expect(await getOrSet(cache, { key: 'key', factory })).toBe('local');
    expect(await getOrSet(cache, { key: 'key', factory })).toBe('local');
    expect(factory).toHaveBeenCalledOnce();
    expect(hasSingleton('redisClient')).toBe(false);
  });

  it.each([
    { environment: 'development', showStaticKeys: true },
    { environment: 'production', showStaticKeys: false },
    { environment: 'test', showStaticKeys: false },
    { environment: undefined, showStaticKeys: false },
  ])('only shows approved static keys in development ($environment)', async ({ environment, showStaticKeys }) => {
    vi.stubEnv('NODE_ENV', environment);
    const logger = mock<Logger>();
    const cache = await createCacheProvider('COUNTRY_SERVICE_ALL', 3, 'TEST', logger);
    const privateKey = 'person@example.test-999999997-token-canary';
    const derivedKey = cacheKey(privateKey);

    try {
      await Promise.all(
        ['ALL', 'ALL_STATUSES', 'HEALTHY'].map(async (key) => {
          await cache.get({ key });
          const reportedKey = showStaticKeys ? key : '[redacted]';
          expect(logger.trace).toHaveBeenCalledWith(`BentoCache memory-only: lookup miss (store=COUNTRY_SERVICE_ALL, key=${reportedKey})`);
        }),
      );

      await Promise.all(
        [privateKey, derivedKey].map(async (key) => {
          await cache.set({ key, value: 'cached' });
          await cache.get({ key });
          await cache.expire({ key });
          await cache.delete({ key });
        }),
      );

      expect(logger.trace).toHaveBeenCalledWith('BentoCache memory-only: lookup hit (store=COUNTRY_SERVICE_ALL, key=[redacted], graced=false)');
      expect(logger.debug).toHaveBeenCalledWith('BentoCache memory-only: entry write completed (store=COUNTRY_SERVICE_ALL, key=[redacted])');
      expect(logger.debug).toHaveBeenCalledWith('BentoCache memory-only: entry logically expired (store=COUNTRY_SERVICE_ALL, key=[redacted])');
      expect(logger.debug).toHaveBeenCalledWith('BentoCache memory-only: entry deletion completed (store=COUNTRY_SERVICE_ALL, key=[redacted])');
      const output = JSON.stringify([logger.trace.mock.calls, logger.debug.mock.calls]);
      expect(output).not.toContain(privateKey);
      expect(output).not.toContain(derivedKey);
    } finally {
      await cache.disconnect();
    }
  });

  it('logs cache events without exposing their keys or values', async () => {
    const logger = mock<Logger>();
    const cache = await createCacheProvider('COUNTRY_SERVICE_ALL', 1, 'TEST', logger);
    const key = 'cache-key-person@example.test-999999997';
    const value = 'cache-value-token-canary';

    try {
      expect(await cache.get({ key })).toBeUndefined();
      await cache.set({ key, value });
      expect(await cache.get({ key })).toBe(value);
      await cache.expire({ key });
      await cache.delete({ key });
      await cache.clear();

      expect(logger.trace).toHaveBeenCalledWith('BentoCache memory-only: lookup miss (store=COUNTRY_SERVICE_ALL, key=[redacted])');
      expect(logger.trace).toHaveBeenCalledWith('BentoCache memory-only: lookup hit (store=COUNTRY_SERVICE_ALL, key=[redacted], graced=false)');
      expect(logger.debug).toHaveBeenCalledWith('BentoCache memory-only: entry write completed (store=COUNTRY_SERVICE_ALL, key=[redacted])');
      expect(logger.debug).toHaveBeenCalledWith('BentoCache memory-only: entry logically expired (store=COUNTRY_SERVICE_ALL, key=[redacted])');
      expect(logger.debug).toHaveBeenCalledWith('BentoCache memory-only: entry deletion completed (store=COUNTRY_SERVICE_ALL, key=[redacted])');
      expect(logger.debug).toHaveBeenCalledWith('BentoCache memory-only: cache clear completed (store=COUNTRY_SERVICE_ALL)');
      const output = JSON.stringify([logger.trace.mock.calls, logger.debug.mock.calls, logger.info.mock.calls, logger.warn.mock.calls, logger.error.mock.calls]);
      expect(output).not.toContain(key);
      expect(output).not.toContain(value);
      expect(output).not.toContain('person@example.test');
      expect(output).not.toContain('999999997');
    } finally {
      await cache.disconnect();
    }
  });

  it('does not disclose unlisted store names or unrecognized bus actions', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    const logger = mock<Logger>();
    const store = 'PRIVATE_STORE_TOKEN_CANARY_999999997';
    const cache = await createCacheProvider(store, 1, 'TEST', logger);
    const emitter = new EventEmitter();
    const bentoLogger = createBentoLogger(logger);
    const bento = new BentoCache({
      default: 'LOCAL_CACHE',
      emitter,
      logger: bentoLogger,
      plugins: [createBentoEventLogger(bentoLogger, 'local')],
      stores: { LOCAL_CACHE: bentostore().useL1Layer(memoryDriver()) },
    });

    try {
      await cache.set({ key: 'key', value: 'value' });
      await cache.get({ key: 'key' });
      emitter.emit('bus:message:received', { message: { type: 'private-bus-token-canary', keys: ['private-key-canary'] } });

      expect(logger.trace).toHaveBeenCalledWith('BentoCache memory-only: lookup hit (store=[unlisted], key=[redacted], graced=false)');
      expect(logger.trace).toHaveBeenCalledWith('BentoCache local: received unknown notification');
      const output = JSON.stringify([logger.trace.mock.calls, logger.debug.mock.calls]);
      expect(output).not.toContain(store);
      expect(output).not.toContain('private-bus-token-canary');
      expect(output).not.toContain('private-key-canary');
    } finally {
      await Promise.all([cache.disconnect(), bento.disconnect()]);
    }
  });

  it('preserves cache operations when event logging and its error fallback fail', async () => {
    const logger = mock<Logger>();
    logger.trace.mockImplementation((message) => {
      if (typeof message === 'string' && message.startsWith('BentoCache memory-only: lookup hit')) {
        throw new Error('private-event-logging-error');
      }
    });
    logger.error.mockImplementation(() => {
      throw new Error('private-fallback-error');
    });
    const warning = vi.spyOn(process, 'emitWarning').mockImplementation(() => {});
    const cache = await createCacheProvider('EVENT_FAILURE_TEST', 1, 'TEST', logger);

    try {
      await cache.set({ key: 'key', value: 'value' });
      await expect(cache.get({ key: 'key' })).resolves.toBe('value');
      expect(warning).toHaveBeenCalledWith('BentoCache diagnostic logging failed');
      expect(JSON.stringify(warning.mock.calls)).not.toContain('private-');
    } finally {
      await cache.disconnect();
    }
  });

  it('reports an event logging failure once and keeps serving cache hits', async () => {
    const logger = mock<Logger>();
    logger.trace.mockImplementation((message) => {
      if (typeof message === 'string' && message.startsWith('BentoCache memory-only: lookup hit')) {
        throw new Error('private-event-logging-error');
      }
    });
    const cache = await createCacheProvider('EVENT_ERROR_TEST', 1, 'TEST', logger);

    try {
      await cache.set({ key: 'key', value: 'value' });
      await expect(cache.get({ key: 'key' })).resolves.toBe('value');
      await expect(cache.get({ key: 'key' })).resolves.toBe('value');
      expect(logger.error).toHaveBeenCalledOnce();
      expect(logger.error).toHaveBeenCalledWith('BentoCache diagnostic logging failed');
    } finally {
      await cache.disconnect();
    }
  });

  it('reports stale hits and failed refreshes without exposing the failure', async () => {
    vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z') });
    const logger = mock<Logger>();
    const cache = await createCacheProvider('CLIENT_FRIENDLY_STATUS_SERVICE_ALL', 1, 'TEST', logger);

    try {
      await getOrSet(cache, { key: 'key', ttl: 1000, grace: '1h', factory: () => 'cached' });
      await vi.advanceTimersByTimeAsync(1001);
      await expect(
        getOrSet(cache, {
          key: 'key',
          ttl: 1000,
          grace: '1h',
          factory: () => {
            throw new Error('private-refresh-error');
          },
        }),
      ).resolves.toBe('cached');
      expect(logger.debug).toHaveBeenCalledWith('BentoCache memory-only: served stale entry during grace period (store=CLIENT_FRIENDLY_STATUS_SERVICE_ALL, key=[redacted], graced=true)');
      expect(logger.warn).toHaveBeenCalledWith('factory failed');
      expect(JSON.stringify([logger.trace.mock.calls, logger.debug.mock.calls, logger.warn.mock.calls])).not.toContain('private-refresh-error');
    } finally {
      await cache.disconnect();
      vi.useRealTimers();
    }
  });

  it('reuses the Redis singleton lazily and retries failed cache initialization', async () => {
    const failure = new Error('connection failed');
    const client = setSingleton('redisClient', createClient());
    const duplicate = vi.spyOn(client, 'duplicate');
    const connect = vi.spyOn(NodeRedisBus.prototype, 'connect').mockRejectedValue(failure);
    const cache = globalCache('SHARED_TEST', { mode: 'shared', maxItems: 2 });
    expect(duplicate).not.toHaveBeenCalled();
    await expect(getOrSet(cache, { key: 'key', factory: () => true })).rejects.toBe(failure);
    await expect(getOrSet(cache, { key: 'key', factory: () => true })).rejects.toBe(failure);
    expect(duplicate).toHaveBeenCalledTimes(2);
    expect(connect).toHaveBeenCalledTimes(2);
  });

  it('enforces independent LRU limits and detects conflicting configuration', async () => {
    const options = { mode: 'memory', maxItems: 1 } satisfies GlobalCacheOptions;
    const a = globalCache('FIRST', options);
    options.maxItems = 2;
    const b = globalCache('SECOND', { mode: 'memory', maxItems: 1 });
    await a.set({ key: 'old', value: 1 });
    await b.set({ key: 'old', value: 2 });
    await a.set({ key: 'new', value: 3 });
    expect(await a.has({ key: 'old' })).toBe(false);
    expect(await b.get({ key: 'old' })).toBe(2);
    expect(() => globalCache('FIRST', { mode: 'shared', maxItems: 1 })).toThrow('different options');
    expect(() => globalCache('FIRST', { mode: 'memory', maxItems: 2 })).toThrow('different options');
    expect(() => globalCache('FIRST:CHILD', { mode: 'memory', maxItems: 1 })).toThrow('namespace separators');
  });

  it('separates namespace segments and rethrows the original factory error', async () => {
    const cache = globalCache('NAMESPACE_TEST', { mode: 'memory', maxItems: 10 });
    await cache.namespace('a:b').set({ key: 'key', value: 'single' });
    await cache.namespace('a').namespace('b').set({ key: 'key', value: 'nested' });
    expect(await cache.namespace('a:b').get({ key: 'key' })).toBe('single');
    expect(await cache.namespace('a').namespace('b').get({ key: 'key' })).toBe('nested');
    const failure = new Error('original failure');
    await expect(
      getOrSet(cache, {
        key: 'failure',
        factory: () => {
          throw failure;
        },
      }),
    ).rejects.toBe(failure);
    expect(await getOrSet(cache, { key: 'failure', factory: () => 'recovered' })).toBe('recovered');
    expect(cacheKey(['a', 'bc'])).not.toBe(cacheKey(['ab', 'c']));
    expect(cacheKey('sample-client')).not.toContain('sample-client');
    expect(cacheKey('sample-client')).toBe(cacheKey(['sample-client']));
    expect(cacheKey('sample-client')).toBe(cacheKey(new Set(['sample-client'])));
    expect(cacheKey(new Set(['b', 'a', 'a']))).toBe(cacheKey(new Set(['a', 'b'])));
    expect(cacheKey(new Set(['b', 'a']))).toBe(cacheKey(['a', 'b']));
    expect(cacheKey(['b', 'a'])).not.toBe(cacheKey(['a', 'b']));
    expect(cacheKey(['a', 'a'])).not.toBe(cacheKey(['a']));

    const setFactory = vi.fn(() => 'from-set-key');
    expect(await getOrSet(cache, { key: new Set(['b', 'a', 'a']), factory: setFactory })).toBe('from-set-key');
    expect(await getOrSet(cache, { key: new Set(['a', 'b']), factory: setFactory })).toBe('from-set-key');
    expect(await cache.get({ key: cacheKey(['a', 'b']) })).toBe('from-set-key');
    expect(setFactory).toHaveBeenCalledOnce();
  });

  it('normalizes names and key operations while keeping hashed identifiers distinct', async () => {
    const cache = globalCache('mixedCaseCache', { mode: 'memory', maxItems: 5 });
    expect(globalCache('MIXED_CASE_CACHE', { mode: 'memory', maxItems: 5 })).toBe(cache);
    await cache.set({ key: 'field2value', value: 'numeric' });
    expect(await cache.get({ key: 'FIELD2VALUE' })).toBe('numeric');
    await cache.setForever({ key: 'some-value', value: 'forever' });
    expect(await cache.pull('SOME_VALUE')).toBe('forever');
    await cache.deleteMany({ keys: ['FIELD2VALUE'] });
    expect(await cache.has({ key: 'field2value' })).toBe(false);
    await cache.set({ key: cacheKey('a-b'), value: 'hyphen' });
    await cache.set({ key: cacheKey('a_b'), value: 'underscore' });
    expect(await cache.get({ key: cacheKey('a-b') })).toBe('hyphen');
    expect(await cache.get({ key: cacheKey('a_b') })).toBe('underscore');
  });

  it('shares ownership across separately loaded server modules for shutdown', async () => {
    const cache = globalCache('SHARED_MODULE_TEST', { mode: 'memory', maxItems: 1 });
    vi.resetModules();
    const otherModule = await import('~/.server/caching/global-cache');
    const otherCache = otherModule.globalCache('SHARED_MODULE_TEST', { mode: 'memory', maxItems: 1 });
    expect(otherCache).toBe(cache);
    await otherModule.closeGlobalCaches();
    expect(hasSingleton('globalCacheRegistry')).toBe(false);
  });

  it('detaches grace background refreshes from request context while preserving foreground AppError correlationId', async () => {
    vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z') });
    const logger = mock<Logger>();
    const cache = await createCacheProvider('CLIENT_FRIENDLY_STATUS_SERVICE_ALL', 2, 'TEST', logger);
    const observations: Array<{ hasContext: boolean; correlationId: string }> = [];
    const url = new URL('https://localhost:3000/en/status');
    const context = new RouterContextProvider();
    context.set(correlationIdContext, 'corr-grace-a');

    try {
      await contextStorageMiddleware({ context, params: {}, request: new Request(url), url, pattern: '' }, async () => {
        await expect(
          getOrSet(cache, {
            key: 'cold-failure',
            ttl: 1000,
            grace: '1h',
            factory: () => {
              throwAppError('Cold failure', ErrorCodes.API_REFDATA_CLIENT_FRIENDLY_STATUS_LIST_FAILED);
            },
          }),
        ).rejects.toMatchObject({
          errorCode: ErrorCodes.API_REFDATA_CLIENT_FRIENDLY_STATUS_LIST_FAILED,
          correlationId: 'corr-grace-a',
        });

        await getOrSet(cache, {
          key: 'status-list',
          ttl: 1000,
          grace: '1h',
          factory: () => {
            observations.push({ hasContext: Option.isSome(findContext()), correlationId: getCorrelationId() });
            return 'v1';
          },
        });

        await vi.advanceTimersByTimeAsync(1001);

        const stale = await getOrSet(cache, {
          key: 'status-list',
          ttl: 1000,
          grace: '1h',
          factory: async () => {
            await Promise.resolve();
            observations.push({ hasContext: Option.isSome(findContext()), correlationId: getCorrelationId() });
            return 'v2';
          },
        });

        expect(stale).toBe('v1');
        return new Response(null, { status: 200 });
      });

      await vi.advanceTimersByTimeAsync(0);
      await Promise.resolve();

      expect(observations).toEqual([
        { hasContext: false, correlationId: '' },
        { hasContext: false, correlationId: '' },
      ]);
      expect(await cache.get({ key: cacheKey('status-list') })).toBe('v2');
    } finally {
      await cache.disconnect();
      vi.useRealTimers();
    }
  });

  it('detaches lazy shared cache provider initialization from the first request context', async () => {
    const client = setSingleton('redisClient', createClient());
    let initHadContext: boolean | undefined;
    let initCorrelationId: string | undefined;

    vi.spyOn(NodeRedisBus.prototype, 'connect').mockImplementation(async () => {
      await Promise.resolve();
      initHadContext = Option.isSome(findContext());
      initCorrelationId = getCorrelationId();
      throw new AppError('Stop after connect probe', ErrorCodes.DEV_TEST_ERROR);
    });
    vi.spyOn(client, 'duplicate');

    const cache = globalCache('LAZY_DETACH_TEST', { mode: 'shared', maxItems: 1 });
    const url = new URL('https://localhost:3000/en/status');
    const context = new RouterContextProvider();
    context.set(correlationIdContext, 'corr-first-request');

    await contextStorageMiddleware({ context, params: {}, request: new Request(url), url, pattern: '' }, async () => {
      await expect(getOrSet(cache, { key: 'key', factory: () => 'value' })).rejects.toBeInstanceOf(AppError);
      expect(getCorrelationId()).toBe('corr-first-request');
      return new Response(null, { status: 200 });
    });

    expect(initHadContext).toBe(false);
    expect(initCorrelationId).toBe('');
  });
});
