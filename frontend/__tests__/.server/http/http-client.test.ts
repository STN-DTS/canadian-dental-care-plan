import { SpanKind, SpanStatusCode, context, propagation, trace } from '@opentelemetry/api';
import { isTracingSuppressed } from '@opentelemetry/core';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace';
import { Container } from 'inversify';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Headers, Request, Response, fetch } from 'undici';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { TYPES } from '~/.server/constants';
import { DefaultHttpClient } from '~/.server/http/http-client';
import { closeProxyAgents } from '~/.server/http/http-proxy';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import type { InstrumentationService } from '~/.server/observability';
import { hasSingleton, singleton } from '~/.server/utils/instance-registry';
import { AppError } from '~/errors/app-error';
import { ErrorCodes } from '~/errors/error-codes';

vi.unmock(import('~/.server/observability/decorator'));

function transportError(code: string) {
  return new TypeError('fetch failed', { cause: Object.assign(new Error('cause'), { code }) });
}

describe('DefaultHttpClient', () => {
  let httpClient: DefaultHttpClient;

  const mockFetch = vi.fn();
  const mockInstrumentationService = mock<InstrumentationService>();

  beforeEach(() => {
    vi.resetAllMocks();
    vi.clearAllMocks();

    httpClient = new DefaultHttpClient(mockInstrumentationService);
    vi.spyOn(httpClient, 'getFetchFn').mockReturnValue(mockFetch);
  });

  function createClientWithLogger() {
    const log = mock<Logger>();
    vi.mocked(createLogger).mockReturnValueOnce(log);
    const client = new DefaultHttpClient(mockInstrumentationService);
    vi.spyOn(client, 'getFetchFn').mockReturnValue(mockFetch);
    return { client, log };
  }

  describe('HTTP dependency tracing', () => {
    const exporter = new InMemorySpanExporter();
    const processor = new SimpleSpanProcessor({ exporter });
    const sdk = new NodeSDK({ autoDetectResources: false, spanProcessors: [processor], logRecordProcessors: [], metricReaders: [] });

    beforeAll(() => sdk.start());
    afterEach(() => exporter.reset());
    afterAll(async () => {
      await sdk.shutdown();
      trace.disable();
      context.disable();
      propagation.disable();
    });

    it.each([200, 302, 400, 401, 403, 404, 429, 503])('records only safe HTTP attributes for status %i by default', async (status) => {
      const response = new Response('response-body-canary', { status });
      const client = new DefaultHttpClient(mock<InstrumentationService>());
      vi.spyOn(client, 'getFetchFn').mockReturnValue(async () => {
        expect(isTracingSuppressed(context.active())).toBe(true);
        return await Promise.resolve(response);
      });

      await trace.getTracer('http-client-test').startActiveSpan('test.request', async (parent) => {
        try {
          await expect(client.instrumentedFetch('http.client.test.posts', 'https://private.example.test/path-canary?token=query-canary', { method: 'post', headers: { authorization: 'Bearer header-canary' }, body: 'request-body-canary' })).resolves.toBe(
            response,
          );
          expect(trace.getActiveSpan()).toBe(parent);
          expect(isTracingSuppressed(context.active())).toBe(false);
        } finally {
          parent.end();
        }
      });

      const spans = exporter.getFinishedSpans();
      expect(spans).toHaveLength(2);
      const dependency = spans.find((span) => span.kind === SpanKind.CLIENT);
      const parent = spans.find((span) => span.name === 'test.request');
      expect(dependency?.name).toBe('http.client.test.posts');
      expect(dependency?.parentSpanContext?.spanId).toBe(parent?.spanContext().spanId);
      expect(dependency?.attributes).toEqual({ 'http.request.method': 'POST', 'http.response.status_code': status, ...(status >= 400 ? { 'error.type': String(status) } : {}) });
      expect(dependency?.status.code).toBe(status >= 400 ? SpanStatusCode.ERROR : SpanStatusCode.UNSET);
      expect(dependency?.events).toEqual([]);
      expect(JSON.stringify(spans.map(({ name, attributes, events, status }) => ({ name, attributes, events, status })))).not.toContain('canary');
      expect(response.bodyUsed).toBe(false);
    });

    it('classifies a transport failure without recording the raw error or inventing an HTTP status', async () => {
      const error = new TypeError('999999997 person-canary@example.test token-canary', { cause: Object.assign(new Error('nested-canary'), { code: 'ECONNRESET' }) });
      const instrumentation = mock<InstrumentationService>();
      const client = new DefaultHttpClient(instrumentation);
      vi.spyOn(client, 'getFetchFn').mockReturnValue(vi.fn().mockRejectedValue(error));

      await expect(client.instrumentedFetch('http.client.test.gets', 'https://example.test')).rejects.toMatchObject({
        name: 'AppError',
        errorCode: ErrorCodes.API_HTTP_REQUEST_FAILED,
        cause: error,
      });

      const spans = exporter.getFinishedSpans();
      expect(spans).toHaveLength(1);
      expect(spans[0]?.attributes).toEqual({ 'http.request.method': 'GET', 'error.type': 'ECONNRESET' });
      expect(spans[0]?.status).toEqual({ code: SpanStatusCode.ERROR, message: 'HTTP request did not complete.' });
      expect(spans[0]?.events).toEqual([]);
      expect(JSON.stringify(spans.map(({ attributes, events, status }) => ({ attributes, events, status })))).not.toMatch(/canary|999999997/);
      expect(instrumentation.countHttpStatus).toHaveBeenCalledExactlyOnceWith('http.client.test.gets', 500);
    });

    it('uses the Request method and preserves its headers and body while propagating the dependency span', async () => {
      const request = new Request('https://example.test', { method: 'POST', headers: { authorization: 'Bearer header-canary' }, body: 'request-body-canary' });
      const client = new DefaultHttpClient(mock<InstrumentationService>());
      const transport = vi.fn<ReturnType<DefaultHttpClient['getFetchFn']>>().mockResolvedValue(new Response(null));
      vi.spyOn(client, 'getFetchFn').mockReturnValue(transport);

      await client.instrumentedFetch('http.client.test.posts', request);

      const spans = exporter.getFinishedSpans();
      expect(spans).toHaveLength(1);
      expect(spans[0]?.attributes).toEqual({ 'http.request.method': 'POST', 'http.response.status_code': 200 });
      expect(transport).toHaveBeenCalledOnce();
      expect(transport.mock.calls[0]?.[0]).toBe(request);
      const outgoingHeaders = new Headers(transport.mock.calls[0]?.[1]?.headers);
      const spanContext = spans[0]?.spanContext();
      expect(outgoingHeaders.get('authorization')).toBe('Bearer header-canary');
      expect(outgoingHeaders.get('traceparent')).toBe(`00-${spanContext?.traceId}-${spanContext?.spanId}-01`);
      expect(request.headers.has('traceparent')).toBe(false);
      expect(request.bodyUsed).toBe(false);
      expect(await request.text()).toBe('request-body-canary');
    });

    it('preserves the idempotency key when tracing and retrying an application request', async () => {
      const applicationId = 'c48267e0-f11c-4624-bba2-3501b2c33aa1';
      const idempotencyKey = applicationId;
      const transport = vi
        .fn<ReturnType<DefaultHttpClient['getFetchFn']>>()
        .mockResolvedValueOnce(new Response('retryable', { status: 400 }))
        .mockResolvedValue(new Response('{}'));
      const client = new DefaultHttpClient(mock<InstrumentationService>());
      vi.spyOn(client, 'getFetchFn').mockReturnValue(transport);

      await client.instrumentedFetch('http.client.test.posts', 'https://example.test', {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: '{}',
        retryOptions: { retries: 1, backoffMs: 0, retryConditions: { 400: ['retryable'] }, retryOnTransportError: false },
      });

      const outgoingHeaders = transport.mock.calls.map(([, init]) => new Headers(init?.headers));
      expect(outgoingHeaders.map((headers) => headers.get('Idempotency-Key'))).toEqual([idempotencyKey, idempotencyKey]);
      expect(outgoingHeaders.every((headers) => headers.has('traceparent'))).toBe(true);
      expect(JSON.stringify(exporter.getFinishedSpans().map((span) => span.attributes))).not.toContain(applicationId);
    });

    it.each(['delete', 'custom-method-canary'])('bounds method attributes without altering the supplied method %s', async (method) => {
      const client = new DefaultHttpClient(mock<InstrumentationService>());
      const transport = vi.fn<ReturnType<DefaultHttpClient['getFetchFn']>>().mockResolvedValue(new Response(null));
      vi.spyOn(client, 'getFetchFn').mockReturnValue(transport);
      const request = new Request('https://example.test', { method: 'POST' });
      const options = { method, headers: { authorization: 'Bearer header-canary' } };

      await client.instrumentedFetch('http.client.test', request, options);

      expect(exporter.getFinishedSpans()[0]?.attributes['http.request.method']).toBe(method === 'delete' ? 'DELETE' : '_OTHER');
      expect(transport.mock.calls[0]?.[1]?.method).toBe(method);
      expect(new Headers(transport.mock.calls[0]?.[1]?.headers).get('authorization')).toBe('Bearer header-canary');
      expect(options).toEqual({ method, headers: { authorization: 'Bearer header-canary' } });
    });

    it('keeps retries and status metrics inside one dependency span', async () => {
      const instrumentation = mock<InstrumentationService>();
      const client = new DefaultHttpClient(instrumentation);
      const response = new Response('accepted');
      const transport = vi
        .fn<ReturnType<DefaultHttpClient['getFetchFn']>>()
        .mockResolvedValueOnce(new Response('retry-body-canary', { status: 503 }))
        .mockResolvedValueOnce(response);
      vi.spyOn(client, 'getFetchFn').mockReturnValue(transport);

      await expect(client.instrumentedFetch('http.client.test.gets', 'https://example.test', { retryOptions: { retries: 1, backoffMs: 0, retryConditions: { 503: [] } } })).resolves.toBe(response);

      const spans = exporter.getFinishedSpans();
      expect(spans).toHaveLength(1);
      expect(spans[0]?.attributes).toEqual({ 'http.request.method': 'GET', 'http.response.status_code': 200 });
      expect(spans[0]?.status.code).toBe(SpanStatusCode.UNSET);
      expect(transport).toHaveBeenCalledTimes(2);
      expect(instrumentation.countHttpStatus.mock.calls).toEqual([
        ['http.client.test.gets', 503],
        ['http.client.test.gets', 200],
      ]);
    });

    it('does not invent a response status when retryable HTTP responses exhaust the retry policy', async () => {
      const instrumentation = mock<InstrumentationService>();
      const client = new DefaultHttpClient(instrumentation);
      vi.spyOn(client, 'getFetchFn').mockReturnValue(vi.fn().mockResolvedValue(new Response('retry-body-canary', { status: 503 })));

      await expect(client.instrumentedFetch('http.client.test.gets', 'https://example.test', { retryOptions: { retries: 1, backoffMs: 0, retryConditions: { 503: [] } } })).rejects.toBeInstanceOf(AppError);

      const spans = exporter.getFinishedSpans();
      expect(spans).toHaveLength(1);
      expect(spans[0]?.attributes).toEqual({ 'http.request.method': 'GET', 'error.type': 'http_request_failed' });
      expect(spans[0]?.events).toEqual([]);
      expect(instrumentation.countHttpStatus.mock.calls).toEqual([
        ['http.client.test.gets', 503],
        ['http.client.test.gets', 503],
      ]);
    });

    it('isolates concurrent requests and never records unrecognized error details', async () => {
      const error = Object.assign(new Error('error-token-canary'), { code: 'untrusted-code-canary' });
      const client = new DefaultHttpClient(mock<InstrumentationService>());
      vi.spyOn(client, 'getFetchFn').mockReturnValue(async () => {
        await Promise.resolve();
        throw error;
      });

      await Promise.all(
        ['first.request', 'second.request'].map(async (name) => {
          await trace.getTracer('http-client-test').startActiveSpan(name, async (parent) => {
            try {
              await expect(client.instrumentedFetch('http.client.test.gets', 'https://example.test')).rejects.toMatchObject({
                name: 'AppError',
                errorCode: ErrorCodes.API_HTTP_REQUEST_FAILED,
                cause: error,
              });
              expect(trace.getActiveSpan()).toBe(parent);
            } finally {
              parent.end();
            }
          });
        }),
      );

      const spans = exporter.getFinishedSpans();
      expect(spans).toHaveLength(4);
      const dependencies = spans.filter((span) => span.kind === SpanKind.CLIENT);
      expect(new Set(dependencies.map((span) => span.spanContext().traceId)).size).toBe(2);

      for (const dependency of dependencies) {
        const parent = spans.find((span) => span.spanContext().spanId === dependency.parentSpanContext?.spanId);
        expect(parent?.name).toMatch(/^(first|second)\.request$/);
        expect(parent?.spanContext().traceId).toBe(dependency.spanContext().traceId);
        expect(dependency.attributes).toEqual({ 'http.request.method': 'GET', 'error.type': 'http_request_failed' });
        expect(dependency.events).toEqual([]);
      }
    });
  });

  describe('instrumentedFetch', () => {
    it('logs the endpoint without credentials, query or fragment when the response has an error status', async () => {
      const { client, log } = createClientWithLogger();
      mockFetch.mockResolvedValueOnce(new Response('response-body-canary', { status: 404 }));

      await client.instrumentedFetch('http.client.test.posts', 'https://user-canary:pass-canary@api.example.test:8443/base/operation?token=query-canary#fragment-canary', { method: 'post', headers: { authorization: 'Bearer header-canary' } });

      expect(log.warn).toHaveBeenCalledExactlyOnceWith('HTTP response returned an error status', {
        'cdcp.operation.name': 'http.client.test.posts',
        'http.request.method': 'POST',
        'server.address': 'api.example.test',
        'server.port': 8443,
        'url.path': '/base/operation',
        'http.response.status_code': 404,
      });
      expect(JSON.stringify([log.debug.mock.calls, log.warn.mock.calls])).not.toMatch(/canary/);
    });

    it('logs the endpoint when the request does not complete', async () => {
      const { client, log } = createClientWithLogger();
      const error = new Error('transport-canary');
      mockFetch.mockRejectedValueOnce(error);

      await expect(client.instrumentedFetch('http.client.test.gets', new Request('https://api.example.test/operation'))).rejects.toMatchObject({
        name: 'AppError',
        errorCode: ErrorCodes.API_HTTP_REQUEST_FAILED,
        cause: error,
      });

      expect(log.warn).toHaveBeenCalledExactlyOnceWith('HTTP request did not complete', {
        'cdcp.operation.name': 'http.client.test.gets',
        'http.request.method': 'GET',
        'server.address': 'api.example.test',
        'url.path': '/operation',
        'error.type': 'http_request_failed',
      });
    });

    it('does not warn for an error status the caller expects, omits error.type on duration, and does not pass the option to fetch', async () => {
      const { client, log } = createClientWithLogger();
      const nowSpy = vi.spyOn(performance, 'now').mockReturnValueOnce(100).mockReturnValueOnce(200);
      mockFetch.mockResolvedValueOnce(new Response(null, { status: 404 }));

      await client.instrumentedFetch('http.client.test.gets', 'https://api.example.test/operation', { expectedStatuses: [404] });
      nowSpy.mockRestore();

      expect(log.warn).not.toHaveBeenCalled();
      expect(mockFetch).toHaveBeenCalledExactlyOnceWith('https://api.example.test/operation', {});
      expect(mockInstrumentationService.countHttpStatus).toHaveBeenCalledExactlyOnceWith('http.client.test.gets', 404);
      expect(mockInstrumentationService.recordHistogram).toHaveBeenCalledExactlyOnceWith(
        'cdcp.http.client.request.duration',
        0.1,
        {
          'cdcp.operation.name': 'http.client.test.gets',
          'http.request.method': 'GET',
          'http.response.status_code': 404,
        },
        expect.objectContaining({ unit: 's' }),
      );
    });

    it('still warns for an error status the caller does not expect', async () => {
      const { client, log } = createClientWithLogger();
      mockFetch.mockResolvedValueOnce(new Response(null, { status: 500 }));

      await client.instrumentedFetch('http.client.test.gets', 'https://api.example.test/operation', { expectedStatuses: [404] });

      expect(log.warn).toHaveBeenCalledExactlyOnceWith('HTTP response returned an error status', expect.objectContaining({ 'http.response.status_code': 500 }));
    });

    it('warns with the endpoint and last status when retries are exhausted', async () => {
      const { client, log } = createClientWithLogger();
      mockFetch.mockResolvedValue(new Response('retry-body-canary', { status: 503 }));

      await expect(
        client.instrumentedFetch('http.client.test.posts', 'https://user:secret@api.example.test/esdc_clients(123)/operation?sin=canary', {
          method: 'post',
          retryOptions: { retries: 1, backoffMs: 0, retryConditions: { 503: [] } },
        }),
      ).rejects.toBeInstanceOf(AppError);

      expect(log.warn).toHaveBeenCalledTimes(2);
      expect(log.warn).toHaveBeenNthCalledWith(1, 'Retrying HTTP request', {
        'cdcp.operation.name': 'http.client.test.posts',
        'cdcp.retry.count': 1,
        'cdcp.retry.limit': 1,
        'http.response.status_code': 503,
      });
      expect(log.warn).toHaveBeenNthCalledWith(2, 'HTTP request retries exhausted', {
        'cdcp.operation.name': 'http.client.test.posts',
        'http.request.method': 'POST',
        'server.address': 'api.example.test',
        'url.path': '/esdc_clients(123)/operation',
        'http.response.status_code': 503,
        'cdcp.retry.limit': 1,
      });
      expect(JSON.stringify(log.warn.mock.calls)).not.toMatch(/canary/);
    });

    it('does not retry when the request AbortSignal is already aborted and logs TimeoutError as error.type', async () => {
      const { client, log } = createClientWithLogger();
      const timeoutError = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      const controller = new AbortController();
      controller.abort(timeoutError);
      mockFetch.mockRejectedValue(timeoutError);

      await expect(
        client.instrumentedFetch('http.client.test.posts', 'https://api.example.test/siteverify', {
          method: 'POST',
          signal: controller.signal,
          retryOptions: { retries: 1, backoffMs: 0 },
        }),
      ).rejects.toMatchObject({
        name: 'AppError',
        errorCode: ErrorCodes.API_HTTP_REQUEST_FAILED,
        cause: timeoutError,
      });

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(log.warn).toHaveBeenCalledExactlyOnceWith('HTTP request did not complete', {
        'cdcp.operation.name': 'http.client.test.posts',
        'http.request.method': 'POST',
        'server.address': 'api.example.test',
        'url.path': '/siteverify',
        'error.type': 'TimeoutError',
      });
    });

    it('does not log, count, or execute a retry when the AbortSignal aborts during backoff', async () => {
      const { client, log } = createClientWithLogger();
      const controller = new AbortController();
      const error = transportError('ECONNRESET');
      mockFetch.mockImplementationOnce(async () => {
        setTimeout(() => controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), 10);
        return await Promise.reject(error);
      });

      await expect(
        client.instrumentedFetch('http.client.test.posts', 'https://api.example.test/siteverify', {
          method: 'POST',
          signal: controller.signal,
          retryOptions: { retries: 1, backoffMs: 200 },
        }),
      ).rejects.toMatchObject({
        name: 'AppError',
        errorCode: ErrorCodes.API_HTTP_REQUEST_FAILED,
        cause: error,
      });

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(mockInstrumentationService.incrementCounter).not.toHaveBeenCalled();
      expect(log.warn).toHaveBeenCalledExactlyOnceWith('HTTP request did not complete', {
        'cdcp.operation.name': 'http.client.test.posts',
        'http.request.method': 'POST',
        'server.address': 'api.example.test',
        'url.path': '/siteverify',
        'error.type': 'ECONNRESET',
      });
    });

    it('records outbound HTTP duration histogram with bounded attributes on success and HTTP error statuses', async () => {
      const nowSpy = vi.spyOn(performance, 'now').mockReturnValueOnce(1000).mockReturnValueOnce(1250).mockReturnValueOnce(2000).mockReturnValueOnce(2500);
      mockFetch.mockResolvedValueOnce(new Response('ok-canary', { status: 200 })).mockResolvedValueOnce(new Response('err-canary', { status: 404 }));

      await httpClient.instrumentedFetch('http.client.test.posts', 'https://api.example.test/path-canary?token=query-canary', { method: 'post' });
      await httpClient.instrumentedFetch('http.client.test.gets', 'https://api.example.test/path-canary', { method: 'custom-method' });
      nowSpy.mockRestore();

      expect(mockInstrumentationService.recordHistogram).toHaveBeenCalledTimes(2);
      expect(mockInstrumentationService.recordHistogram).toHaveBeenNthCalledWith(
        1,
        'cdcp.http.client.request.duration',
        0.25,
        {
          'cdcp.operation.name': 'http.client.test.posts',
          'http.request.method': 'POST',
          'http.response.status_code': 200,
        },
        expect.objectContaining({ unit: 's', advice: { explicitBucketBoundaries: expect.arrayContaining([0.005, 1, 10, 30]) } }),
      );
      expect(mockInstrumentationService.recordHistogram).toHaveBeenNthCalledWith(
        2,
        'cdcp.http.client.request.duration',
        0.5,
        {
          'cdcp.operation.name': 'http.client.test.gets',
          'http.request.method': '_OTHER',
          'http.response.status_code': 404,
          'error.type': '404',
        },
        expect.objectContaining({ unit: 's' }),
      );
      expect(JSON.stringify(mockInstrumentationService.recordHistogram.mock.calls)).not.toContain('canary');
      expect(mockInstrumentationService.incrementCounter).not.toHaveBeenCalled();
    });

    it('records duration histogram and retry counter for retryable status and transport retries', async () => {
      const { client, log } = createClientWithLogger();
      const nowSpy = vi.spyOn(performance, 'now').mockReturnValueOnce(100).mockReturnValueOnce(400);
      mockFetch
        .mockResolvedValueOnce(new Response('retry-body', { status: 503 }))
        .mockRejectedValueOnce(transportError('ECONNRESET'))
        .mockResolvedValueOnce(new Response(null, { status: 200 }));

      const response = await client.instrumentedFetch('http.client.test.gets', 'https://api.example.test/operation', {
        method: 'GET',
        retryOptions: { retries: 2, backoffMs: 0, retryConditions: { 503: [] } },
      });
      nowSpy.mockRestore();

      expect(response.status).toBe(200);
      expect(mockInstrumentationService.incrementCounter).toHaveBeenCalledTimes(2);
      expect(mockInstrumentationService.incrementCounter).toHaveBeenNthCalledWith(
        1,
        'cdcp.http.client.request.retries',
        {
          'cdcp.operation.name': 'http.client.test.gets',
          'http.request.method': 'GET',
          'error.type': '503',
        },
        expect.objectContaining({ description: expect.any(String) }),
      );
      expect(mockInstrumentationService.incrementCounter).toHaveBeenNthCalledWith(
        2,
        'cdcp.http.client.request.retries',
        {
          'cdcp.operation.name': 'http.client.test.gets',
          'http.request.method': 'GET',
          'error.type': 'ECONNRESET',
        },
        expect.objectContaining({ description: expect.any(String) }),
      );
      expect(log.warn).toHaveBeenCalledTimes(2);
      expect(log.warn).toHaveBeenNthCalledWith(1, 'Retrying HTTP request', {
        'cdcp.operation.name': 'http.client.test.gets',
        'cdcp.retry.count': 1,
        'cdcp.retry.limit': 2,
        'http.response.status_code': 503,
      });
      expect(log.warn).toHaveBeenNthCalledWith(2, 'Retrying HTTP request', {
        'cdcp.operation.name': 'http.client.test.gets',
        'cdcp.retry.count': 2,
        'cdcp.retry.limit': 2,
        'error.type': 'ECONNRESET',
      });
      expect(mockInstrumentationService.recordHistogram).toHaveBeenCalledExactlyOnceWith(
        'cdcp.http.client.request.duration',
        0.3,
        {
          'cdcp.operation.name': 'http.client.test.gets',
          'http.request.method': 'GET',
          'http.response.status_code': 200,
        },
        expect.objectContaining({ unit: 's' }),
      );
    });

    it('records duration histogram without inventing a status code on transport failure', async () => {
      const { client, log } = createClientWithLogger();
      const nowSpy = vi.spyOn(performance, 'now').mockReturnValueOnce(500).mockReturnValueOnce(750);
      mockFetch.mockRejectedValueOnce(transportError('ECONNRESET'));

      await expect(client.instrumentedFetch('http.client.test.posts', 'https://api.example.test/operation', { method: 'POST' })).rejects.toMatchObject({
        errorCode: ErrorCodes.API_HTTP_REQUEST_FAILED,
      });
      nowSpy.mockRestore();

      expect(log.warn).toHaveBeenCalledExactlyOnceWith('HTTP request did not complete', {
        'cdcp.operation.name': 'http.client.test.posts',
        'http.request.method': 'POST',
        'server.address': 'api.example.test',
        'url.path': '/operation',
        'error.type': 'ECONNRESET',
      });
      expect(mockInstrumentationService.recordHistogram).toHaveBeenCalledExactlyOnceWith(
        'cdcp.http.client.request.duration',
        0.25,
        {
          'cdcp.operation.name': 'http.client.test.posts',
          'http.request.method': 'POST',
          'error.type': 'ECONNRESET',
        },
        expect.objectContaining({ unit: 's' }),
      );
    });

    it('records duration histogram with last status when retries are exhausted', async () => {
      const nowSpy = vi.spyOn(performance, 'now').mockReturnValueOnce(1000).mockReturnValueOnce(1600);
      mockFetch.mockResolvedValue(new Response('busy', { status: 503 }));

      await expect(
        httpClient.instrumentedFetch('http.client.test.gets', 'https://api.example.test/operation', {
          retryOptions: { retries: 1, backoffMs: 0, retryConditions: { 503: [] } },
        }),
      ).rejects.toBeInstanceOf(AppError);
      nowSpy.mockRestore();

      expect(mockInstrumentationService.recordHistogram).toHaveBeenCalledExactlyOnceWith(
        'cdcp.http.client.request.duration',
        0.6,
        {
          'cdcp.operation.name': 'http.client.test.gets',
          'http.request.method': 'GET',
          'http.response.status_code': 503,
          'error.type': '503',
        },
        expect.objectContaining({ unit: 's' }),
      );
    });

    it('does not warn for a successful response', async () => {
      const { client, log } = createClientWithLogger();
      mockFetch.mockResolvedValueOnce(new Response(null, { status: 200 }));

      await client.instrumentedFetch('http.client.test.gets', 'https://api.example.test/operation');

      expect(log.warn).not.toHaveBeenCalled();
    });

    it('calls fetch and instrumentationService on success', async () => {
      mockFetch.mockResolvedValueOnce(new Response(null, { status: 200 }));

      const res = await httpClient.instrumentedFetch('example-metric', 'https://api.example.com');

      expect(res.status).toBe(200);
      expect(mockInstrumentationService.countHttpStatus).toHaveBeenCalledWith('example-metric', 200);
      expect(mockInstrumentationService.countHttpStatus).toHaveBeenCalledOnce();
    });

    it('retries on matched status and body condition', async () => {
      const response = new Response('retry this', { status: 503 });
      mockFetch.mockResolvedValue(response);

      await expect(
        httpClient.instrumentedFetch('example-metric', 'https://api.example.com', {
          retryOptions: {
            retries: 1,
            backoffMs: 1,
            retryConditions: {
              503: [/retry this/],
            },
          },
        }),
      ).rejects.toThrow(AppError);

      expect(mockInstrumentationService.countHttpStatus).toHaveBeenCalledWith('example-metric', 503);
      expect(mockInstrumentationService.countHttpStatus).toHaveBeenCalledTimes(2);
    });

    it('retries on matched status and no body condition', async () => {
      const response = new Response('retry this', { status: 503 });
      mockFetch.mockResolvedValue(response);

      await expect(
        httpClient.instrumentedFetch('example-metric', 'https://api.example.com', {
          retryOptions: {
            retries: 1,
            backoffMs: 1,
            retryConditions: {
              503: [],
            },
          },
        }),
      ).rejects.toThrow(AppError);

      expect(mockInstrumentationService.countHttpStatus).toHaveBeenCalledWith('example-metric', 503);
      expect(mockInstrumentationService.countHttpStatus).toHaveBeenCalledTimes(2);
    });

    it('does not retry if body does not match', async () => {
      const response = new Response('not matching', { status: 503 });
      mockFetch.mockResolvedValue(response);

      const res = await httpClient.instrumentedFetch('example-metric', 'https://api.example.com', {
        retryOptions: {
          retries: 1,
          backoffMs: 1,
          retryConditions: {
            503: [/something else/],
          },
        },
      });

      expect(res.status).toBe(503);
      expect(mockInstrumentationService.countHttpStatus).toHaveBeenCalledWith('example-metric', 503);
      expect(mockInstrumentationService.countHttpStatus).toHaveBeenCalledOnce();
    });

    it('uses default retry options if none provided', async () => {
      const response = new Response(null, { status: 503 });
      mockFetch.mockResolvedValue(response);

      const res = await httpClient.instrumentedFetch('example-metric', 'https://api.example.com', {
        retryOptions: {},
      });

      expect(res.status).toBe(503);
      expect(mockInstrumentationService.countHttpStatus).toHaveBeenCalledWith('example-metric', 503);
      expect(mockInstrumentationService.countHttpStatus).toHaveBeenCalledOnce();
    });

    it('calls instrumentationService with 500 on unexpected error', async () => {
      mockFetch.mockRejectedValue(new Error('Network fail'));

      await expect(httpClient.instrumentedFetch('example-metric', 'https://api.example.com')).rejects.toThrow();

      expect(mockInstrumentationService.countHttpStatus).toHaveBeenCalledWith('example-metric', 500);
      expect(mockInstrumentationService.countHttpStatus).toHaveBeenCalledOnce();
    });

    it('retries transport failures by default', async () => {
      mockFetch.mockRejectedValueOnce(transportError('UND_ERR_HEADERS_TIMEOUT')).mockResolvedValueOnce(new Response(null, { status: 201 }));

      const res = await httpClient.instrumentedFetch('example-metric', 'https://api.example.com', { method: 'POST', retryOptions: { retries: 1, backoffMs: 0 } });

      expect(res.status).toBe(201);
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it.each(['UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_SOCKET', 'ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT'])('does not replay a write after %s when transport retries are disabled', async (code) => {
      const error = transportError(code);
      mockFetch.mockRejectedValue(error);

      await expect(httpClient.instrumentedFetch('example-metric', 'https://api.example.com', { method: 'POST', retryOptions: { retries: 3, backoffMs: 0, retryOnTransportError: false } })).rejects.toMatchObject({
        name: 'AppError',
        errorCode: ErrorCodes.API_HTTP_REQUEST_FAILED,
        cause: error,
      });

      expect(mockFetch).toHaveBeenCalledOnce();
    });

    it('still retries a configured retry condition when transport retries are disabled', async () => {
      mockFetch.mockResolvedValueOnce(new Response('duplicate key', { status: 400 })).mockResolvedValueOnce(new Response(null, { status: 201 }));

      const res = await httpClient.instrumentedFetch('example-metric', 'https://api.example.com', {
        method: 'POST',
        retryOptions: { retries: 3, backoffMs: 0, retryOnTransportError: false, retryConditions: { 400: [/duplicate key/] } },
      });

      expect(res.status).toBe(201);
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });
  });

  describe('getFetchFn and DI', () => {
    afterEach(async () => {
      await closeProxyAgents();
    });

    it('is injectable via an Inversify container', () => {
      const container = new Container();
      container.bind(TYPES.InstrumentationService).toConstantValue(mock<InstrumentationService>());
      container.bind(TYPES.HttpClient).to(DefaultHttpClient);

      expect(container.get(TYPES.HttpClient)).toBeInstanceOf(DefaultHttpClient);
    });

    it('returns undici fetch when no proxyUrl is configured', () => {
      const client = new DefaultHttpClient(mock<InstrumentationService>());

      expect(client.getFetchFn({})).toBe(fetch);
      expect(hasSingleton('httpProxyAgents')).toBe(false);
    });

    it('routes proxy requests through the cached ProxyAgent', async () => {
      const proxiedUrls: string[] = [];
      const proxyServer = createServer((req, res) => {
        proxiedUrls.push(req.url ?? '');
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('proxied-ok');
      });

      await new Promise<void>((resolve) => {
        proxyServer.listen(0, '127.0.0.1', resolve);
      });

      try {
        const { port } = proxyServer.address() as AddressInfo;
        const proxyUrl = `http://127.0.0.1:${port}`;
        const client = new DefaultHttpClient(mock<InstrumentationService>());
        const proxyFetch = client.getFetchFn({ proxyUrl, timeout: 5000 });

        const cachedAgent = [...singleton('httpProxyAgents').values()][0];
        expect(cachedAgent).toBeDefined();
        const dispatchSpy = vi.spyOn(cachedAgent!, 'dispatch');

        const response = await proxyFetch('http://upstream.example.test/resource');

        expect(response.status).toBe(200);
        expect(await response.text()).toBe('proxied-ok');
        expect(dispatchSpy).toHaveBeenCalledOnce();
        expect(proxiedUrls).toEqual(['http://upstream.example.test/resource']);
      } finally {
        await closeProxyAgents();
        await new Promise<void>((resolve) => {
          proxyServer.close(() => resolve());
        });
      }
    });
  });
});
