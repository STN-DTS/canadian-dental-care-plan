import type { NextFunction, Request, Response } from 'express';
import { Response as UndiciResponse } from 'undici';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createRumAgentScriptHandler } from '~/.server/express-server/dynatrace-rum/agent-script-handler';
import type { RumAgentScriptCache, RumAgentScriptConfig } from '~/.server/express-server/dynatrace-rum/agent-script-handler';
import type { FetchFn } from '~/.server/http/http-client';

import { createTestCacheFactory } from '../../caching/fixtures/test-cache-factory';
import type { TestCacheFactory } from '../../caching/fixtures/test-cache-factory';

const EMBEDDED_CONFIG = 'uam=1|app=4ea9adea09b9c11e|reportUrl=/rb_123|agentUri=/ruxitagentjs_ICA_123.js';
const VALID_SCRIPT = `/* DT */ var dT_={cfg:"${EMBEDDED_CONFIG}"};var pad="${'a'.repeat(12_000)}";`;

const baseConfig: RumAgentScriptConfig = {
  completeScriptUrl: new URL('https://dynatrace.internal/jstag/managed/676a0299-9802-4933-99d4-481318a557db/4ea9adea09b9c11e_complete.js'),
  agentCacheTtlSeconds: 3600,
  proxyTimeoutMs: 2000,
};

function createPassthroughCache(): RumAgentScriptCache {
  return {
    getOrSet: async <T>(options: { factory: () => T | Promise<T> }) => await options.factory(),
  };
}

function createMockRequest(options: { method?: string; originalUrl?: string; headers?: Record<string, string> } = {}): Request {
  const headers = new Map(Object.entries(options.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    method: options.method ?? 'GET',
    originalUrl: options.originalUrl ?? '/metrics/lib.js',
    get: (name: string) => headers.get(name.toLowerCase()),
  } as unknown as Request;
}

interface MockResponseState {
  statusCode?: number;
  headers: Map<string, string>;
  body?: string;
  ended: boolean;
}

function createMockResponse(): { response: Response; state: MockResponseState } {
  const state: MockResponseState = { headers: new Map(), ended: false };
  const response = {
    get headersSent() {
      return state.ended;
    },
    get writableEnded() {
      return state.ended;
    },
    setHeader(name: string, value: string) {
      state.headers.set(name.toLowerCase(), value);
      return this;
    },
    status(code: number) {
      state.statusCode = code;
      return this;
    },
    send(body: string) {
      state.body = body;
      state.ended = true;
      return this;
    },
    end() {
      state.ended = true;
      return this;
    },
  } as unknown as Response;

  return { response, state };
}

const noopNext = (() => {}) as NextFunction;

describe('createRumAgentScriptHandler', () => {
  let cacheFactory: TestCacheFactory | undefined;

  afterEach(async () => {
    if (cacheFactory) {
      await cacheFactory.close();
      cacheFactory = undefined;
    }
  });

  it('returns 404 no-store when upstream responds 404', async () => {
    const fetchUpstream = vi.fn<FetchFn>().mockResolvedValueOnce(new UndiciResponse('Not Found', { status: 404 }));
    const handler = createRumAgentScriptHandler({ config: baseConfig, agentCache: createPassthroughCache(), fetchUpstream, failureBackoffMs: 0 });
    const { response, state } = createMockResponse();

    await handler(createMockRequest(), response, noopNext);

    expect(state.statusCode).toBe(404);
    expect(state.headers.get('cache-control')).toBe('no-store');
  });

  it('returns 502 no-store when upstream responds with non-200/404 status or oversized script (>512 KiB)', async () => {
    const fetchUpstream = vi
      .fn<FetchFn>()
      .mockResolvedValueOnce(new UndiciResponse('Server Error', { status: 503 }))
      .mockResolvedValueOnce(new UndiciResponse(`/* DT */ var dT_={cfg:"${EMBEDDED_CONFIG}"};"${'x'.repeat(600_000)}"`, { status: 200, headers: { 'content-type': 'application/javascript' } }));
    const handler = createRumAgentScriptHandler({ config: baseConfig, agentCache: createPassthroughCache(), fetchUpstream, failureBackoffMs: 0 });

    const first = createMockResponse();
    await handler(createMockRequest(), first.response, noopNext);
    expect(first.state.statusCode).toBe(502);

    const second = createMockResponse();
    await handler(createMockRequest(), second.response, noopNext);
    expect(second.state.statusCode).toBe(502);
  });

  it('sets explicit ETag, Content-Type, and bounded Cache-Control and delegates HEAD/304 handling to response.send', async () => {
    const fetchUpstream = vi.fn<FetchFn>().mockResolvedValueOnce(
      new UndiciResponse(VALID_SCRIPT, {
        status: 200,
        headers: { 'content-type': 'text/javascript; charset=utf-8' },
      }),
    );
    const handler = createRumAgentScriptHandler({ config: baseConfig, agentCache: createPassthroughCache(), fetchUpstream });

    const res = createMockResponse();
    await handler(createMockRequest({ method: 'GET' }), res.response, noopNext);

    expect(res.state.statusCode).toBe(200);
    expect(res.state.headers.get('content-type')).toBe('application/javascript; charset=utf-8');
    expect(res.state.headers.get('cache-control')).toBe('public, max-age=3600');
    expect(res.state.headers.get('etag')).toMatch(/^"[a-f0-9]{64}"$/);
    expect(res.state.body).toContain('reportUrl=/metrics/collect');
    expect(res.state.body).toContain('|tp=500,50,1"');
  });

  it('prevents concurrent cold-start failure stampedes behind real BentoCache mutex using in-factory backoff', async () => {
    cacheFactory = createTestCacheFactory();
    const agentCache = cacheFactory.getGlobalCache('DYNATRACE_RUM_AGENT', { maxItems: 1, mode: 'shared' });

    const fetchUpstream = vi.fn<FetchFn>().mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
      throw new Error('Upstream down');
    });

    const handler = createRumAgentScriptHandler({ config: baseConfig, agentCache, fetchUpstream, failureBackoffMs: 15_000 });
    const responses = Array.from({ length: 6 }, () => createMockResponse());

    await Promise.all(responses.map(async ({ response }) => await handler(createMockRequest(), response, noopNext)));

    // All 6 concurrent cold misses fail fast with 502, but only ONE upstream attempt was made.
    expect(fetchUpstream).toHaveBeenCalledOnce();

    for (const { state } of responses) {
      expect(state.statusCode).toBe(502);
      expect(state.headers.get('cache-control')).toBe('no-store');
    }
  });
});
