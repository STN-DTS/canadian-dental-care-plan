import type { Request } from 'express';
import { EventEmitter } from 'node:events';
import { Response as UndiciResponse } from 'undici';
import { describe, expect, it, vi } from 'vitest';

import { BeaconCircuitBreaker } from '~/.server/express-server/dynatrace-rum/circuit-breaker';
import { readBoundedRawBody, readBoundedResponseText } from '~/.server/express-server/dynatrace-rum/stream-readers';

const FROZEN_NOW = Temporal.Instant.from('2026-12-20T12:00:00Z');

interface MockStreamRequest extends EventEmitter {
  readableEnded: boolean;
  complete: boolean;
  pause: ReturnType<typeof vi.fn>;
  get: (headerName: string) => string | undefined;
}

function createMockStreamRequest(options: { headers?: Record<string, string>; readableEnded?: boolean; complete?: boolean } = {}): MockStreamRequest {
  const emitter = new EventEmitter();
  const normalizedHeaders = new Map(Object.entries(options.headers ?? {}).map(([key, value]) => [key.toLowerCase(), value]));

  return Object.assign(emitter, {
    readableEnded: options.readableEnded ?? false,
    complete: options.complete ?? false,
    pause: vi.fn(),
    get: (headerName: string) => normalizedHeaders.get(headerName.toLowerCase()),
  });
}

describe('BeaconCircuitBreaker', () => {
  it('stays closed below threshold and resets consecutive failures after a success', () => {
    vi.useFakeTimers({ now: FROZEN_NOW });
    const breaker = new BeaconCircuitBreaker(3, 10_000);

    expect(breaker.isOpen()).toBe(false);
    expect(breaker.recordFailure()).toBe(false);
    expect(breaker.recordFailure()).toBe(false);

    breaker.recordSuccess();

    // Two more failures should not open the breaker because consecutiveFailures reset to 0.
    expect(breaker.recordFailure()).toBe(false);
    expect(breaker.recordFailure()).toBe(false);
    expect(breaker.isOpen()).toBe(false);
  });

  it('opens at the failure threshold and stays open until openDurationMs elapses', () => {
    vi.useFakeTimers({ now: FROZEN_NOW });
    const breaker = new BeaconCircuitBreaker(2, 30_000);

    expect(breaker.recordFailure()).toBe(false);
    expect(breaker.recordFailure()).toBe(true);
    expect(breaker.isOpen()).toBe(true);

    vi.advanceTimersByTime(29_999);
    expect(breaker.isOpen()).toBe(true);

    vi.advanceTimersByTime(1);
    expect(breaker.isOpen()).toBe(false);
  });

  it('ignores late in-flight successes and failures while already open', () => {
    vi.useFakeTimers({ now: FROZEN_NOW });
    const breaker = new BeaconCircuitBreaker(2, 10_000);

    expect(breaker.recordFailure()).toBe(false);
    expect(breaker.recordFailure()).toBe(true);
    expect(breaker.isOpen()).toBe(true);

    // A late success from a pre-outage in-flight request must NOT close the open breaker.
    vi.advanceTimersByTime(2_000);
    breaker.recordSuccess();
    expect(breaker.isOpen()).toBe(true);

    // A late failure while open must NOT extend the cooldown window past the original 10s.
    expect(breaker.recordFailure()).toBe(false);
    vi.advanceTimersByTime(8_000);
    expect(breaker.isOpen()).toBe(false);
  });

  it('re-opens immediately on the first post-cooldown failure and resets cleanly on post-cooldown success', () => {
    vi.useFakeTimers({ now: FROZEN_NOW });
    const breaker = new BeaconCircuitBreaker(2, 10_000);

    expect(breaker.recordFailure()).toBe(false);
    expect(breaker.recordFailure()).toBe(true);

    vi.advanceTimersByTime(10_000);
    expect(breaker.isOpen()).toBe(false);

    // First failure after cooldown re-opens immediately without needing 2 failures.
    expect(breaker.recordFailure()).toBe(true);
    expect(breaker.isOpen()).toBe(true);

    // After another cooldown, a success resets consecutiveFailures so a full threshold is needed again.
    vi.advanceTimersByTime(10_000);
    expect(breaker.isOpen()).toBe(false);
    breaker.recordSuccess();

    expect(breaker.recordFailure()).toBe(false);
    expect(breaker.isOpen()).toBe(false);
    expect(breaker.recordFailure()).toBe(true);
    expect(breaker.isOpen()).toBe(true);
  });
});

describe('readBoundedRawBody', () => {
  it('reads valid multi-chunk Buffer and string payloads up to maxBytes', async () => {
    const request = createMockStreamRequest({ headers: { 'content-length': '11' } });
    const pending = readBoundedRawBody(request as unknown as Request, 11, 1000);

    request.emit('data', Buffer.from('hello '));
    request.emit('data', 'world');
    request.complete = true;
    request.emit('end');
    request.emit('close');

    const result = await pending;
    expect(result).toEqual({ ok: true, body: Buffer.from('hello world') });
    expect(request.pause).not.toHaveBeenCalled();
  });

  it('returns an empty buffer immediately when readableEnded is true', async () => {
    const request = createMockStreamRequest({ readableEnded: true });
    const result = await readBoundedRawBody(request as unknown as Request, 64, 1000);

    expect(result).toEqual({ ok: true, body: Buffer.alloc(0) });
  });

  it('rejects declared oversized Content-Length immediately without reading the stream', async () => {
    const request = createMockStreamRequest({ headers: { 'content-length': '129' } });
    const result = await readBoundedRawBody(request as unknown as Request, 128, 1000);

    expect(result).toEqual({ ok: false, reason: 'too_large' });
    expect(request.listenerCount('data')).toBe(0);
  });

  it('rejects non-numeric or negative declared Content-Length as invalid', async () => {
    const invalidRequest = createMockStreamRequest({ headers: { 'content-length': 'not-a-number' } });
    const negativeRequest = createMockStreamRequest({ headers: { 'content-length': '-5' } });

    await expect(readBoundedRawBody(invalidRequest as unknown as Request, 128, 1000)).resolves.toEqual({ ok: false, reason: 'invalid' });
    await expect(readBoundedRawBody(negativeRequest as unknown as Request, 128, 1000)).resolves.toEqual({ ok: false, reason: 'invalid' });
  });

  it('pauses the stream and returns too_large when streamed bytes exceed maxBytes', async () => {
    const request = createMockStreamRequest();
    const pending = readBoundedRawBody(request as unknown as Request, 8, 1000);

    request.emit('data', Buffer.from('12345'));
    request.emit('data', Buffer.from('6789'));

    const result = await pending;
    expect(result).toEqual({ ok: false, reason: 'too_large' });
    expect(request.pause).toHaveBeenCalledTimes(1);
    expect(request.listenerCount('data')).toBe(0);
  });

  it('pauses the stream and returns timeout when body does not finish within timeoutMs', async () => {
    vi.useFakeTimers({ now: FROZEN_NOW });
    const request = createMockStreamRequest();
    const pending = readBoundedRawBody(request as unknown as Request, 64, 500);

    request.emit('data', Buffer.from('partial'));
    await vi.advanceTimersByTimeAsync(500);

    const result = await pending;
    expect(result).toEqual({ ok: false, reason: 'timeout' });
    expect(request.pause).toHaveBeenCalledTimes(1);
    expect(request.listenerCount('data')).toBe(0);
  });

  it('returns invalid on premature close when request.complete is false', async () => {
    const request = createMockStreamRequest({ complete: false });
    const pending = readBoundedRawBody(request as unknown as Request, 64, 1000);

    request.emit('data', Buffer.from('partial'));
    request.emit('close');

    const result = await pending;
    expect(result).toEqual({ ok: false, reason: 'invalid' });
  });

  it('ignores close when request.complete is true and resolves on end', async () => {
    const request = createMockStreamRequest({ complete: true });
    const pending = readBoundedRawBody(request as unknown as Request, 64, 1000);

    request.emit('data', Buffer.from('done'));
    request.emit('close');
    request.emit('end');

    const result = await pending;
    expect(result).toEqual({ ok: true, body: Buffer.from('done') });
  });

  it('returns invalid when the request stream emits an error', async () => {
    const request = createMockStreamRequest();
    const pending = readBoundedRawBody(request as unknown as Request, 64, 1000);

    request.emit('error', new Error('socket reset'));

    const result = await pending;
    expect(result).toEqual({ ok: false, reason: 'invalid' });
  });
});

describe('readBoundedResponseText', () => {
  it('reads valid multi-chunk UTF-8 response bodies up to maxBytes', async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('OK(BF)|'));
        controller.enqueue(encoder.encode('rp=/metrics/collect'));
        controller.close();
      },
    });
    const response = new UndiciResponse(stream, { status: 200 });

    const result = await readBoundedResponseText(response, 26);
    expect(result).toEqual({ ok: true, text: 'OK(BF)|rp=/metrics/collect' });
  });

  it('returns empty text when response.body is null', async () => {
    const response = new UndiciResponse(null, { status: 204 });

    const result = await readBoundedResponseText(response, 1024);
    expect(result).toEqual({ ok: true, text: '' });
  });

  it('cancels the reader, releases lock, and returns too_large when response exceeds maxBytes', async () => {
    const cancelSpy = vi.fn();
    const encoder = new TextEncoder();
    let chunkCount = 0;

    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunkCount += 1;
        controller.enqueue(encoder.encode('123456'));

        if (chunkCount >= 5) {
          controller.close();
        }
      },
      cancel: cancelSpy,
    });
    const response = new UndiciResponse(stream, { status: 200 });

    const result = await readBoundedResponseText(response, 10);
    expect(result).toEqual({ ok: false, reason: 'too_large' });
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(response.body?.locked).toBe(false);
  });
});
