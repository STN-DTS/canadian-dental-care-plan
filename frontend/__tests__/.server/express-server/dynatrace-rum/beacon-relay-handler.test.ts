import type { NextFunction, Request, Response } from 'express';
import { EventEmitter } from 'node:events';
import { Response as UndiciResponse } from 'undici';
import { describe, expect, it, vi } from 'vitest';

import { createRumBeaconRelayHandler } from '~/.server/express-server/dynatrace-rum/beacon-relay-handler';
import type { RumBeaconRelayConfig } from '~/.server/express-server/dynatrace-rum/beacon-relay-handler';
import type { CircuitBreaker } from '~/.server/express-server/dynatrace-rum/circuit-breaker';
import type { FetchFn } from '~/.server/http/http-client';

const ENV_ID = '676a0299-9802-4933-99d4-481318a557db';
const APP_ID = '4ea9adea09b9c11e';
const BEACON_PATH = `/metrics/rb_${ENV_ID}`;

const baseConfig: RumBeaconRelayConfig = {
  environmentId: ENV_ID,
  applicationId: APP_ID,
  beaconUrl: new URL(`https://dynatrace.internal/bf/${ENV_ID}`),
  beaconMaxBodyBytes: 64,
  beaconMaxInFlight: 1,
  proxyTimeoutMs: 50,
};

function createStubCircuitBreaker(overrides: Partial<CircuitBreaker> = {}): CircuitBreaker & {
  isOpen: ReturnType<typeof vi.fn>;
  recordSuccess: ReturnType<typeof vi.fn>;
  recordFailure: ReturnType<typeof vi.fn>;
} {
  return {
    isOpen: vi.fn(() => false),
    recordSuccess: vi.fn(),
    recordFailure: vi.fn(() => false),
    ...overrides,
  } as unknown as CircuitBreaker & {
    isOpen: ReturnType<typeof vi.fn>;
    recordSuccess: ReturnType<typeof vi.fn>;
    recordFailure: ReturnType<typeof vi.fn>;
  };
}

function createMockRequest(options: { method?: string; originalUrl?: string; headers?: Record<string, string>; body?: string; hangBody?: boolean } = {}): Request {
  const emitter = new EventEmitter();
  const headers = new Map(
    Object.entries({
      host: 'srv024.service.canada.ca',
      origin: 'https://srv024.service.canada.ca',
      'sec-fetch-site': 'same-origin',
      'content-type': 'text/plain; charset=utf-8',
      ...options.headers,
    }).map(([k, v]) => [k.toLowerCase(), v]),
  );

  const req = Object.assign(emitter, {
    method: options.method ?? 'POST',
    protocol: 'https',
    originalUrl: options.originalUrl ?? `${BEACON_PATH}?type=js3&app=${APP_ID}`,
    ip: '198.51.100.42',
    socket: { remoteAddress: '198.51.100.42' },
    readableEnded: options.method === 'GET',
    complete: !options.hangBody,
    pause: vi.fn(),
    get: (name: string) => headers.get(name.toLowerCase()),
  });

  if (options.method !== 'GET' && !options.hangBody) {
    queueMicrotask(() => {
      if (options.body) {
        emitter.emit('data', Buffer.from(options.body));
      }

      emitter.emit('end');
    });
  }

  return req as unknown as Request;
}

interface MockResponseState {
  statusCode?: number;
  headers: Map<string, string>;
  body?: string;
  ended: boolean;
}

function createMockResponse(): { response: Response; state: MockResponseState } {
  const emitter = new EventEmitter();
  const state: MockResponseState = { headers: new Map(), ended: false };
  const response = Object.assign(emitter, {
    get headersSent() {
      return state.ended;
    },
    get writableEnded() {
      return state.ended;
    },
    get writableFinished() {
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
  }) as unknown as Response;

  return { response, state };
}

const noopNext = (() => {}) as NextFunction;

describe('createRumBeaconRelayHandler', () => {
  it('sheds load with 503 when bulkhead is full without recording upstream failure', async () => {
    let releaseFirst!: () => void;
    const fetchUpstream = vi.fn<FetchFn>().mockImplementationOnce(
      async () =>
        await new Promise<UndiciResponse>((resolve) => {
          releaseFirst = () => resolve(new UndiciResponse('OK(BF)', { status: 200 }));
        }),
    );

    const breaker = createStubCircuitBreaker();
    const handler = createRumBeaconRelayHandler({ config: baseConfig, circuitBreaker: breaker, fetchUpstream });
    const first = createMockResponse();
    const second = createMockResponse();

    const p1 = handler(createMockRequest({ method: 'GET' }), first.response, noopNext);
    await handler(createMockRequest({ method: 'GET' }), second.response, noopNext);

    expect(second.state.statusCode).toBe(503);
    expect(breaker.recordFailure).not.toHaveBeenCalled();

    releaseFirst();
    await p1;
    expect(first.state.statusCode).toBe(200);
  });

  it('returns 413/408 with Connection: close and 400 on invalid body without recording upstream failure', async () => {
    const fetchUpstream = vi.fn<FetchFn>();
    const breaker = createStubCircuitBreaker();
    const handler = createRumBeaconRelayHandler({ config: baseConfig, circuitBreaker: breaker, fetchUpstream });

    // Oversized -> 413 + Connection: close
    const oversized = createMockResponse();
    await handler(createMockRequest({ body: 'x'.repeat(128) }), oversized.response, noopNext);
    expect(oversized.state.statusCode).toBe(413);
    expect(oversized.state.headers.get('connection')).toBe('close');

    // Slow body -> 408 + Connection: close
    const timedOut = createMockResponse();
    await handler(createMockRequest({ hangBody: true }), timedOut.response, noopNext);
    expect(timedOut.state.statusCode).toBe(408);
    expect(timedOut.state.headers.get('connection')).toBe('close');

    // Invalid negative content-length -> 400
    const invalid = createMockResponse();
    await handler(createMockRequest({ headers: { 'content-length': '-5' } }), invalid.response, noopNext);
    expect(invalid.state.statusCode).toBe(400);

    expect(breaker.recordFailure).not.toHaveBeenCalled();
    expect(fetchUpstream).not.toHaveBeenCalled();
  });

  it('enforces a single shared end-to-end deadline across body read and upstream fetch', async () => {
    const fetchUpstream = vi.fn<FetchFn>().mockImplementationOnce(
      async (_input, init) =>
        await new Promise<UndiciResponse>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('Timed out')), { once: true });
        }),
    );

    const breaker = createStubCircuitBreaker();
    const handler = createRumBeaconRelayHandler({ config: { ...baseConfig, proxyTimeoutMs: 80 }, circuitBreaker: breaker, fetchUpstream });
    const req = createMockRequest({ hangBody: true });
    const res = createMockResponse();

    // Deliver body after 45ms; remaining upstream budget should be ~35ms (total ~80ms, not 160ms).
    const startMs = performance.now();
    setTimeout(() => {
      req.emit('data', Buffer.from('abc'));
      req.emit('end');
    }, 45);

    await handler(req, res.response, noopNext);
    const elapsedMs = performance.now() - startMs;

    expect(res.state.statusCode).toBe(502);
    expect(elapsedMs).toBeLessThan(140);
  });

  it('returns 502 and records failure when upstream 200 response exceeds 16 KiB', async () => {
    const fetchUpstream = vi.fn<FetchFn>().mockResolvedValueOnce(new UndiciResponse(`OK(BF)|${'a'.repeat(20_000)}`, { status: 200 }));
    const breaker = createStubCircuitBreaker();
    const handler = createRumBeaconRelayHandler({ config: baseConfig, circuitBreaker: breaker, fetchUpstream });
    const res = createMockResponse();

    await handler(createMockRequest({ method: 'GET' }), res.response, noopNext);

    expect(res.state.statusCode).toBe(502);
    expect(breaker.recordFailure).toHaveBeenCalledOnce();
  });

  it('does not record infra failure on non-infra upstream 400/429 statuses', async () => {
    const fetchUpstream = vi.fn<FetchFn>().mockResolvedValueOnce(new UndiciResponse('Bad Request details', { status: 400 }));
    const breaker = createStubCircuitBreaker();
    const handler = createRumBeaconRelayHandler({ config: baseConfig, circuitBreaker: breaker, fetchUpstream });
    const res = createMockResponse();

    await handler(createMockRequest({ method: 'GET' }), res.response, noopNext);

    expect(res.state.statusCode).toBe(502);
    expect(res.state.body).toBeUndefined();
    expect(breaker.recordFailure).not.toHaveBeenCalled();
  });

  it('records success and forwards valid OK(BF) upstream response verbatim', async () => {
    const upstreamBody = `OK(BF)|reportUrl=${BEACON_PATH}|cors=1`;
    const fetchUpstream = vi.fn<FetchFn>().mockResolvedValueOnce(new UndiciResponse(upstreamBody, { status: 200 }));
    const breaker = createStubCircuitBreaker();
    const handler = createRumBeaconRelayHandler({ config: baseConfig, circuitBreaker: breaker, fetchUpstream });
    const res = createMockResponse();

    await handler(createMockRequest({ method: 'GET' }), res.response, noopNext);

    expect(res.state.statusCode).toBe(200);
    expect(res.state.body).toBe(upstreamBody);
    expect(breaker.recordSuccess).toHaveBeenCalledOnce();
  });
});
