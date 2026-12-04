import { ROOT_CONTEXT, context as otelContext } from '@opentelemetry/api';
import type { Attributes, MetricOptions } from '@opentelemetry/api';
import { isTracingSuppressed, suppressTracing } from '@opentelemetry/core';
import { ATTR_ERROR_TYPE, ATTR_HTTP_REQUEST_METHOD, ATTR_HTTP_RESPONSE_STATUS_CODE, ATTR_SERVER_ADDRESS, ATTR_SERVER_PORT, ATTR_URL_PATH } from '@opentelemetry/semantic-conventions';
import { inject, injectable } from 'inversify';
import { setTimeout as sleep } from 'node:timers/promises';
import { Request, fetch } from 'undici';
import type { RequestInfo, RequestInit, Response } from 'undici';

import { TYPES } from '~/.server/constants';
import { getProxyAgent } from '~/.server/http/http-proxy';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { ATTR_CDCP_OPERATION_NAME, ATTR_CDCP_RETRY_COUNT, ATTR_CDCP_RETRY_LIMIT } from '~/.server/logging/log-attributes';
import { runOutsideRequestContext } from '~/.server/middlewares/context-storage';
import type { InstrumentationService } from '~/.server/observability';
import { Traced, TracedHttpRequest } from '~/.server/observability/decorator';
import { getEnv } from '~/.server/utils/env-utils';
import { throwAppError } from '~/.server/utils/error-utils';
import { normalizeMethod } from '~/.server/utils/otel-instrumentation-utils';
import { isAppError } from '~/errors/app-error';
import type { AppError } from '~/errors/app-error';
import { ErrorCodes } from '~/errors/error-codes';
import { findOperationalErrorCode } from '~/instrumentation/operational-error-type';

/**
 * A custom fetch(..) function that can be used for making HTTP requests.
 * Primarily used for intercepting responses or configuring an HTTP proxy.
 */
export type FetchFn = typeof fetch;

/**
 * Options for configuring a custom fetch function.
 */
export interface FetchOptions {
  /**
   * The proxy URL to be used for HTTP requests.
   * If provided, the fetch function will use this proxy.
   */
  proxyUrl?: string;

  /**
   * Timeout value (in milliseconds) for the fetch requests.
   * If not provided, a default timeout may be used.
   */
  timeout?: number;
}

/**
 * Options for configuring a retry mechanism for fetch function.
 */
interface RetryOptions {
  /**
   * Maximum number of retry attempts (excluding the first try).
   * Set to 0 or undefined to disable retries.
   */
  retries?: number;

  /**
   * Base delay in milliseconds before the first retry attempt.
   * Retry N waits N * backoffMs.
   */
  backoffMs?: number;

  /**
   * A mapping of HTTP status codes to body matchers (string or RegExp) that should trigger a retry.
   * If the array is empty, any response with the corresponding status code will trigger a retry.
   */
  retryConditions?: {
    [statusCode: number]: (string | RegExp)[];
  };

  /**
   * Whether to retry when the request throws without a response (socket reset, timeout, etc.).
   * Defaults to true. Set to false for requests that create or change records: the upstream may
   * have processed the request even though no response arrived, so a retry can create a duplicate.
   */
  retryOnTransportError?: boolean;
}

const HTTP_CLIENT_DURATION_METRIC_NAME = 'cdcp.http.client.request.duration';
const HTTP_CLIENT_RETRIES_METRIC_NAME = 'cdcp.http.client.request.retries';

// Explicit second-scale buckets aligned with OTel HTTP semconv plus 30s for slower submissions/uploads.
const HTTP_CLIENT_DURATION_METRIC_OPTIONS: MetricOptions = {
  description: 'Duration of outbound HTTP requests made through HttpClient.',
  unit: 's',
  advice: { explicitBucketBoundaries: [0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10, 30] },
};

const HTTP_CLIENT_RETRIES_METRIC_OPTIONS: MetricOptions = {
  description: 'Number of retry attempts scheduled for outbound HTTP requests.',
};

/**
 * Options for performing a fetch request with conditional retry logic
 * based on HTTP status codes and optional response body matchers.
 */
interface FetchRetryOptions {
  fetchFn: typeof fetch;
  input: RequestInfo;
  init: RequestInit;
  metricPrefix: string;
  retryConditions: Record<number, (string | RegExp)[]>;
}

type FetchWithRetriesOptions = FetchRetryOptions &
  Required<Pick<RetryOptions, 'retries' | 'backoffMs' | 'retryOnTransportError'>> & {
    requestMethod: string;
    getLastResponseStatus: () => number | undefined;
  };

/**
 * Extended options for instrumented fetch calls.
 */
export type InstrumentedFetchOptions = RequestInit &
  FetchOptions & {
    retryOptions?: RetryOptions;

    /**
     * 4xx/5xx statuses the caller handles as a normal outcome, such as 404 for "not found".
     * These are logged at TRACE instead of WARN.
     */
    expectedStatuses?: readonly number[];
  };

/**
 * Returns the request method and endpoint attributes. Only the host, port and path are kept;
 * credentials, query strings and fragments are dropped, and log sinks redact record keys in `url.path`.
 */
function getRequestAttributes(input: RequestInfo | URL, method: string | undefined): Attributes & { [ATTR_HTTP_REQUEST_METHOD]: string } {
  const url = URL.parse(input instanceof Request ? input.url : input.toString());
  const requestMethod = normalizeMethod(method ?? (input instanceof Request ? input.method : 'GET'));

  if (!url) {
    return { [ATTR_HTTP_REQUEST_METHOD]: requestMethod };
  }

  return {
    [ATTR_HTTP_REQUEST_METHOD]: requestMethod,
    [ATTR_SERVER_ADDRESS]: url.hostname,
    ...(url.port ? { [ATTR_SERVER_PORT]: Number(url.port) } : {}),
    [ATTR_URL_PATH]: url.pathname,
  };
}

function isRetryConditionError(error: AppError): boolean {
  return error.errorCode === ErrorCodes.API_HTTP_RETRY_NO_CONDITIONS || error.errorCode === ErrorCodes.API_HTTP_RETRY_CONDITION_MATCHED;
}

/**
 * Service interface for managing HTTP requests with optional instrumentation and proxy support.
 */
export interface HttpClient {
  /**
   * Creates a custom fetch function based on the provided options.
   *
   * @param options - Configuration options for the fetch function.
   * @returns A custom fetch function.
   */
  getFetchFn(options: FetchOptions): FetchFn;

  /**
   * Makes an HTTP request with status metrics and privacy-safe dependency tracing.
   *
   * @param metricPrefix - A fixed, code-defined name used for metrics and the dependency span; never include request data.
   * @param input - The input for the HTTP request, which can be a URL or a `RequestInfo` object.
   * @param options - (Optional) Additional options for the request, including proxy settings, initialization options and retry configuration.
   * @returns A promise that resolves with the `Response` object from the HTTP request.
   * @throws Will throw an error if the HTTP request fails.
   */
  instrumentedFetch(metricPrefix: string, input: RequestInfo | URL, options?: InstrumentedFetchOptions): Promise<Response>;
}

@injectable()
export class DefaultHttpClient implements HttpClient {
  private readonly log: Logger;
  private readonly instrumentationService: InstrumentationService;

  constructor(@inject(TYPES.InstrumentationService) instrumentationService: InstrumentationService) {
    this.log = createLogger('DefaultHttpClient');
    this.instrumentationService = instrumentationService;
  }

  @Traced()
  getFetchFn(options: FetchOptions): FetchFn {
    this.log.debug('Getting fetch function');
    const { proxyUrl, timeout } = options;

    if (proxyUrl) {
      const proxyTlsTimeout = timeout ?? getEnv().HTTP_PROXY_TLS_TIMEOUT;
      const dispatcher = getProxyAgent(proxyUrl, proxyTlsTimeout);

      return async (input, init) => {
        // Detach pooled socket creation from the triggering request's ALS (and active OTel
        // span when @TracedHttpRequest suppresses transport tracing) so keep-alive sockets
        // do not retain the opening request's router context or session state.
        const activeOtelContext = otelContext.active();
        const dispatchOtelContext = isTracingSuppressed(activeOtelContext) ? suppressTracing(ROOT_CONTEXT) : activeOtelContext;

        return await runOutsideRequestContext(async () => await otelContext.with(dispatchOtelContext, async () => await fetch(input, { ...init, dispatcher })));
      };
    }

    this.log.debug('No proxy configured; using global fetch');
    return fetch;
  }

  @TracedHttpRequest()
  async instrumentedFetch(metricPrefix: string, input: RequestInfo | URL, options: InstrumentedFetchOptions = {}): Promise<Response> {
    const requestAttributes = { [ATTR_CDCP_OPERATION_NAME]: metricPrefix, ...getRequestAttributes(input, options.method) };
    const requestMethod = requestAttributes[ATTR_HTTP_REQUEST_METHOD];
    this.log.debug('Executing instrumented HTTP request', requestAttributes);
    const { proxyUrl, timeout, retryOptions, expectedStatuses = [], ...init } = options;

    // Configure default retry options if not specified
    const { retries = 0, backoffMs = 100, retryConditions = {}, retryOnTransportError = true } = retryOptions ?? {};

    const baseFetchFn = this.getFetchFn({ proxyUrl, timeout });
    let lastResponseStatus: number | undefined;

    const fetchFn: FetchFn = async (fetchInput, fetchInit) => {
      lastResponseStatus = undefined;
      const response = await baseFetchFn(fetchInput, fetchInit);
      lastResponseStatus = response.status;
      return response;
    };

    const startTimeMs = performance.now();

    const recordDuration = (extraAttributes: Attributes) => {
      const durationSeconds = Math.max(0, (performance.now() - startTimeMs) / 1000);
      this.instrumentationService.recordHistogram(
        HTTP_CLIENT_DURATION_METRIC_NAME,
        durationSeconds,
        {
          [ATTR_CDCP_OPERATION_NAME]: metricPrefix,
          [ATTR_HTTP_REQUEST_METHOD]: requestMethod,
          ...extraAttributes,
        },
        HTTP_CLIENT_DURATION_METRIC_OPTIONS,
      );
    };

    try {
      const response = await this.fetchWithRetries({
        fetchFn,
        input,
        init,
        metricPrefix,
        requestMethod,
        getLastResponseStatus: () => lastResponseStatus,
        retryConditions,
        retries,
        backoffMs,
        retryOnTransportError,
      });

      const isUnexpectedErrorStatus = response.status >= 400 && !expectedStatuses.includes(response.status);

      if (isUnexpectedErrorStatus) {
        // Callers own the failure outcome; this records which endpoint answered.
        this.log.warn('HTTP response returned an error status', { ...requestAttributes, [ATTR_HTTP_RESPONSE_STATUS_CODE]: response.status });
      } else {
        this.log.trace('HTTP response received', { [ATTR_CDCP_OPERATION_NAME]: metricPrefix, [ATTR_HTTP_RESPONSE_STATUS_CODE]: response.status });
      }

      this.instrumentationService.countHttpStatus(metricPrefix, response.status);
      recordDuration({
        [ATTR_HTTP_RESPONSE_STATUS_CODE]: response.status,
        ...(isUnexpectedErrorStatus && { [ATTR_ERROR_TYPE]: String(response.status) }),
      });

      return response;
    } catch (error) {
      // Only instrument with status 500 if the failure was not due to an expected AppError
      // (e.g., not a retry condition match); this indicates the fetch itself failed.
      if (!isAppError(error)) {
        const errorType = findOperationalErrorCode(error) ?? 'http_request_failed';
        this.log.warn('HTTP request did not complete', { ...requestAttributes, [ATTR_ERROR_TYPE]: errorType });
        this.instrumentationService.countHttpStatus(metricPrefix, 500);
        recordDuration({ [ATTR_ERROR_TYPE]: errorType });
        throwAppError('HTTP request did not complete.', ErrorCodes.API_HTTP_REQUEST_FAILED, { cause: error });
      } else if (isRetryConditionError(error) && lastResponseStatus !== undefined) {
        this.log.warn('HTTP request retries exhausted', { ...requestAttributes, [ATTR_HTTP_RESPONSE_STATUS_CODE]: lastResponseStatus, [ATTR_CDCP_RETRY_LIMIT]: retries });
        recordDuration({ [ATTR_HTTP_RESPONSE_STATUS_CODE]: lastResponseStatus, [ATTR_ERROR_TYPE]: String(lastResponseStatus) });
      } else {
        recordDuration({ [ATTR_ERROR_TYPE]: 'http_request_failed' });
      }

      throw error;
    }
  }

  private async fetchWithRetries(options: FetchWithRetriesOptions, attemptNumber = 1): Promise<Response> {
    try {
      return await this.fetchWithRetryConditions(options);
    } catch (error) {
      const { retries, backoffMs, retryOnTransportError, metricPrefix, requestMethod, getLastResponseStatus } = options;
      const isRetryCondition = isAppError(error) && isRetryConditionError(error);
      const retryable = isAppError(error) ? isRetryCondition : retryOnTransportError;
      const retryCount = attemptNumber - 1;

      if (!retryable || retryCount >= retries) {
        throw error;
      }

      const lastResponseStatus = isRetryCondition ? getLastResponseStatus() : undefined;
      const retryErrorType = lastResponseStatus !== undefined ? String(lastResponseStatus) : (findOperationalErrorCode(error) ?? 'http_request_failed');

      await sleep((retryCount + 1) * backoffMs);
      this.instrumentationService.incrementCounter(
        HTTP_CLIENT_RETRIES_METRIC_NAME,
        {
          [ATTR_CDCP_OPERATION_NAME]: metricPrefix,
          [ATTR_HTTP_REQUEST_METHOD]: requestMethod,
          [ATTR_ERROR_TYPE]: retryErrorType,
        },
        HTTP_CLIENT_RETRIES_METRIC_OPTIONS,
      );
      this.log.warn('Retrying HTTP request', { [ATTR_CDCP_OPERATION_NAME]: metricPrefix, [ATTR_CDCP_RETRY_COUNT]: retryCount + 1, [ATTR_CDCP_RETRY_LIMIT]: retries });
      return await this.fetchWithRetries(options, attemptNumber + 1);
    }
  }

  /**
   * Fetches a resource and checks for retry conditions based on the response status and body.
   *
   * @param fetchFn - The fetch function to use for making the request.
   * @param input - The input for the HTTP request, which can be a URL or a `RequestInfo` object.
   * @param init - The initialization options for the fetch request.
   * @param metricPrefix - The prefix used for instrumentation metrics.
   * @param retryConditions - A map of status codes to response body contents that should trigger a retry.
   * @returns A promise that resolves with the `Response` object from the HTTP request.
   */
  private async fetchWithRetryConditions({ fetchFn, input, init, metricPrefix, retryConditions }: FetchRetryOptions): Promise<Response> {
    const response = await fetchFn(input, init);

    // Check if the response status is configured to be retried
    const conditions = retryConditions[response.status];

    if (!conditions) {
      return response;
    }

    // Clone the response before reading its body to avoid consuming the original stream
    const body = await response.clone().text();

    // Retry on this status regardless of body content
    if (conditions.length === 0) {
      this.instrumentationService.countHttpStatus(metricPrefix, response.status);
      throwAppError('HTTP response matched a retryable status without body conditions.', ErrorCodes.API_HTTP_RETRY_NO_CONDITIONS);
    }

    // Retry only if the body matches one of the configured retry conditions (string or regex)
    const matchedCondition = conditions.find((condition) => (typeof condition === 'string' ? condition === body : condition.test(body)));

    if (matchedCondition) {
      this.instrumentationService.countHttpStatus(metricPrefix, response.status);
      throwAppError('HTTP response matched a retry condition.', ErrorCodes.API_HTTP_RETRY_CONDITION_MATCHED);
    }

    // Response matched a retriable status but not a retriable body - treat as successful
    return response;
  }
}
