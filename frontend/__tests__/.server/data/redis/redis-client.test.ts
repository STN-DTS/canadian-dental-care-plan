import { RouterContextProvider } from 'react-router';

import { context, propagation, trace } from '@opentelemetry/api';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { Option } from 'effect';
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { createClientMock, createSentinelMock, infoMock, warnMock, debugMock, traceMock, errorMock } = vi.hoisted(() => ({
  createClientMock: vi.fn(),
  createSentinelMock: vi.fn(),
  infoMock: vi.fn(),
  warnMock: vi.fn(),
  debugMock: vi.fn(),
  traceMock: vi.fn(),
  errorMock: vi.fn(),
}));

vi.mock('redis', () => ({
  createClient: createClientMock,
  createSentinel: createSentinelMock,
}));

vi.mock('~/.server/logging', () => ({
  createLogger: vi.fn(() => ({
    info: infoMock,
    warn: warnMock,
    debug: debugMock,
    trace: traceMock,
    error: errorMock,
  })),
}));

vi.mock('~/.server/utils/env-utils', () => ({
  getEnv: vi.fn(),
}));

import { closeRedisClient, getRedisClient } from '~/.server/data/redis/redis-client';
import { contextStorageMiddleware, findContext } from '~/.server/middlewares/context-storage';
import { getEnv } from '~/.server/utils/env-utils';
import { deleteSingleton, hasSingleton } from '~/.server/utils/instance-registry';

function createFakeClient() {
  const emitter = new EventEmitter();
  return Object.assign(emitter, {
    isOpen: false,
    connect: vi.fn(async function (this: { isOpen: boolean }) {
      this.isOpen = true;
      await Promise.resolve();
    }),
    close: vi.fn(async function (this: { isOpen: boolean }) {
      this.isOpen = false;
      await Promise.resolve();
    }),
  });
}

describe('redis-client', () => {
  beforeEach(() => {
    deleteSingleton('redisClient');
    vi.clearAllMocks();
  });

  afterEach(() => {
    deleteSingleton('redisClient');
  });

  it('configures Sentinel without passthroughClientErrorEvents, logs topology-change events, and handles client-error directly', async () => {
    const fakeSentinel = createFakeClient();
    createSentinelMock.mockReturnValue(fakeSentinel);
    vi.mocked(getEnv, { partial: true }).mockReturnValue({
      REDIS_SENTINEL_NAME: 'myprimary',
      REDIS_SENTINEL_HOST: 'redis-dev',
      REDIS_SENTINEL_PORT: 26_379,
      REDIS_COMMAND_TIMEOUT_SECONDS: 5,
    });

    await getRedisClient();

    expect(createSentinelMock).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'myprimary',
        scanInterval: 30_000,
        commandOptions: { timeout: 5000 },
      }),
    );
    expect(createSentinelMock.mock.calls[0]?.[0]).not.toHaveProperty('passthroughClientErrorEvents');

    fakeSentinel.emit('topology-change', {
      type: 'MASTER_CHANGE',
      node: { host: 'redis-dev-1.redis-headless-dev', port: 6379 },
    });

    expect(infoMock).toHaveBeenCalledWith('Redis Sentinel primary changed', {
      'server.address': 'redis-dev-1.redis-headless-dev',
      'server.port': 6379,
    });

    infoMock.mockClear();
    fakeSentinel.emit('topology-change', { type: 'SENTINE_LIST_CHANGE', size: 3 });

    expect(traceMock).toHaveBeenCalledWith('Redis Sentinel topology changed');
    expect(infoMock).not.toHaveBeenCalled();

    const connectionRefused = Object.assign(new Error('connect ECONNREFUSED 172.18.70.213:6379'), { code: 'ECONNREFUSED' });
    fakeSentinel.emit('client-error', {
      type: 'MASTER',
      node: { host: 'redis-dev-0.redis-headless-dev', port: 6379 },
      error: connectionRefused,
    });

    expect(warnMock).toHaveBeenCalledWith(connectionRefused, {
      'error.type': 'Error',
      'cdcp.error.code': 'ECONNREFUSED',
      'server.address': 'redis-dev-0.redis-headless-dev',
      'server.port': 6379,
    });
    expect(errorMock).not.toHaveBeenCalled();
  });

  it('drops duplicate string observe errors from @redis/client while logging real Sentinel errors', async () => {
    const fakeSentinel = createFakeClient();
    createSentinelMock.mockReturnValue(fakeSentinel);
    vi.mocked(getEnv, { partial: true }).mockReturnValue({
      REDIS_SENTINEL_NAME: 'myprimary',
      REDIS_SENTINEL_HOST: 'redis-dev',
      REDIS_SENTINEL_PORT: 26_379,
      REDIS_COMMAND_TIMEOUT_SECONDS: 5,
    });

    await getRedisClient();

    fakeSentinel.emit('error', 'obseve client error: Error: connect ECONNREFUSED 172.19.255.65:26379');
    fakeSentinel.emit('error', 'observe client error: Error: connect ECONNREFUSED 172.19.255.65:26379');
    expect(errorMock).not.toHaveBeenCalled();

    const sentinelError = Object.assign(new Error('connect ECONNREFUSED 172.19.255.65:26379'), { code: 'ECONNREFUSED' });
    fakeSentinel.emit('error', sentinelError);

    expect(errorMock).toHaveBeenCalledTimes(1);
    expect(errorMock).toHaveBeenCalledWith(sentinelError, {
      'error.type': 'Error',
      'cdcp.error.code': 'ECONNREFUSED',
      'server.address': 'redis-dev',
      'server.port': 26_379,
    });
  });

  it('closes an open Redis client and clears the singleton registry', async () => {
    const fakeSentinel = createFakeClient();
    createSentinelMock.mockReturnValue(fakeSentinel);
    vi.mocked(getEnv, { partial: true }).mockReturnValue({
      REDIS_SENTINEL_NAME: 'myprimary',
      REDIS_SENTINEL_HOST: 'redis-dev',
      REDIS_SENTINEL_PORT: 26_379,
      REDIS_COMMAND_TIMEOUT_SECONDS: 5,
    });

    await getRedisClient();
    expect(hasSingleton('redisClient')).toBe(true);
    expect(fakeSentinel.isOpen).toBe(true);

    await closeRedisClient();

    expect(fakeSentinel.close).toHaveBeenCalledTimes(1);
    expect(hasSingleton('redisClient')).toBe(false);
  });

  it('is a no-op when closeRedisClient is called before any client is created', async () => {
    await expect(closeRedisClient()).resolves.toBeUndefined();
    expect(hasSingleton('redisClient')).toBe(false);
  });

  it('detaches lazy client creation and connect() from the triggering request ALS and active OTel span', async () => {
    const sdk = new NodeSDK({ autoDetectResources: false, spanProcessors: [], logRecordProcessors: [], metricReaders: [] });
    sdk.start();

    let createHadContext: boolean | undefined;
    let createSpan: ReturnType<typeof trace.getActiveSpan>;
    let connectHadContext: boolean | undefined;
    let connectSpan: ReturnType<typeof trace.getActiveSpan>;

    const fakeClient = createFakeClient();
    fakeClient.connect.mockImplementation(async function (this: { isOpen: boolean }) {
      connectHadContext = Option.isSome(findContext());
      connectSpan = trace.getActiveSpan();
      this.isOpen = true;
      await Promise.resolve();
    });
    createClientMock.mockImplementation(() => {
      createHadContext = Option.isSome(findContext());
      createSpan = trace.getActiveSpan();
      return fakeClient;
    });
    vi.mocked(getEnv, { partial: true }).mockReturnValue({
      REDIS_STANDALONE_HOST: 'localhost',
      REDIS_STANDALONE_PORT: 6379,
      REDIS_COMMAND_TIMEOUT_SECONDS: 5,
    });

    const routerContext = new RouterContextProvider();
    const url = new URL('https://example.test/api/health');

    try {
      await contextStorageMiddleware({ context: routerContext, request: new Request(url), url, params: {}, pattern: '/api/health' }, async () => {
        return await trace.getTracer('redis-client-test').startActiveSpan('health.request', async (span) => {
          try {
            await getRedisClient();
            expect(Option.getOrUndefined(findContext())).toBe(routerContext);
            expect(trace.getActiveSpan()).toBe(span);
            return new Response(null);
          } finally {
            span.end();
          }
        });
      });

      expect(createHadContext).toBe(false);
      expect(createSpan).toBeUndefined();
      expect(connectHadContext).toBe(false);
      expect(connectSpan).toBeUndefined();
    } finally {
      await sdk.shutdown();
      trace.disable();
      context.disable();
      propagation.disable();
    }
  });
});
