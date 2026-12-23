import { ATTR_ERROR_TYPE, ATTR_HTTP_REQUEST_METHOD, ATTR_HTTP_RESPONSE_STATUS_CODE } from '@opentelemetry/semantic-conventions';
import type { Request, RequestHandler, Response } from 'express';

import type { CircuitBreaker } from '~/.server/express-server/dynatrace-rum/circuit-breaker';
import { sendNoStoreStatus, sendNoStoreText } from '~/.server/express-server/dynatrace-rum/http-responses';
import { buildOutboundBeaconHeaders } from '~/.server/express-server/dynatrace-rum/privacy';
import { classifyBeaconUpstreamResponse } from '~/.server/express-server/dynatrace-rum/protocol';
import { validateBeaconRequest } from '~/.server/express-server/dynatrace-rum/request-guards';
import { readBoundedRawBody, readBoundedResponseText } from '~/.server/express-server/dynatrace-rum/stream-readers';
import type { FetchFn } from '~/.server/http/http-client';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import type { DynatraceRumEnabledSettings } from '~/.server/web/configs/dynatrace-rum-config';

const MAX_BEACON_RESPONSE_BYTES = 16 * 1024;

/** Narrow settings slice required by {@link createRumBeaconRelayHandler} (ISP). */
export type RumBeaconRelayConfig = Pick<DynatraceRumEnabledSettings, 'environmentId' | 'applicationId' | 'beaconUrl' | 'beaconMaxBodyBytes' | 'beaconMaxInFlight' | 'proxyTimeoutMs'>;

/** Dependencies required to construct the `/metrics/rb_<environmentId>` beacon relay handler. */
export interface RumBeaconRelayHandlerDependencies {
  /** Narrow Dynatrace RUM beacon relay settings. */
  readonly config: RumBeaconRelayConfig;
  /** Circuit breaker abstraction protecting upstream beacon forwarding (DIP). */
  readonly circuitBreaker: CircuitBreaker;
  /** Upstream fetch function bound to the dedicated RUM pool. */
  readonly fetchUpstream: FetchFn;
}

/**
 * Reads an incoming `POST` beacon body under size and timeout caps, writing the corresponding
 * `413`/`408`/`400` response on failure.
 *
 * @returns `{ ok: true, body }` (with `body: undefined` on `GET`) or `{ ok: false }` after responding.
 */
async function readBeaconRequestBodyOrRespond(request: Request, response: Response, maxBodyBytes: number, remainingTimeoutMs: number, log: Logger): Promise<{ readonly ok: true; readonly body?: Buffer } | { readonly ok: false }> {
  if (request.method !== 'POST') {
    return { ok: true };
  }

  const readResult = await readBoundedRawBody(request, maxBodyBytes, remainingTimeoutMs);

  if (readResult.ok) {
    return { ok: true, body: readResult.body };
  }

  if (readResult.reason === 'too_large') {
    log.warn('Rejected oversized Dynatrace RUM beacon payload', {
      [ATTR_ERROR_TYPE]: 'rum_beacon_payload_too_large',
      [ATTR_HTTP_RESPONSE_STATUS_CODE]: 413,
    });
    response.setHeader('Connection', 'close');
    sendNoStoreStatus(response, 413);
    return { ok: false };
  }

  if (readResult.reason === 'timeout') {
    response.setHeader('Connection', 'close');
    sendNoStoreStatus(response, 408);
    return { ok: false };
  }

  sendNoStoreStatus(response, 400);
  return { ok: false };
}

/**
 * Creates the named Express handler relaying `POST|GET /metrics/rb_<environmentId>` RUM beacons to
 * Dynatrace Managed `/bf/<environmentId>`.
 *
 * Enforces same-origin, exact environment beacon path, application ID, circuit breaker, concurrency
 * bulkhead, a single shared end-to-end deadline across body reading and upstream forwarding, strict
 * header/cookie privacy allowlisting, IP masking, and upstream response scrubbing.
 *
 * @param deps - Config, circuit breaker, and upstream fetch dependencies.
 * @returns Named Express request handler (`rumBeaconRelayHandler`).
 */
export function createRumBeaconRelayHandler(deps: RumBeaconRelayHandlerDependencies): RequestHandler {
  const { config, circuitBreaker, fetchUpstream } = deps;
  const log = createLogger('express/dynatrace-rum/beacon-relay-handler');
  let inFlightBeacons = 0;

  return async function rumBeaconRelayHandler(request, response) {
    const validation = validateBeaconRequest(request, config.environmentId, config.applicationId);

    if (!validation.ok) {
      if (validation.allow) {
        response.setHeader('Allow', validation.allow);
      }

      if (validation.errorType) {
        log.warn('Rejected Dynatrace RUM beacon request', {
          [ATTR_ERROR_TYPE]: validation.errorType,
          [ATTR_HTTP_REQUEST_METHOD]: request.method,
          [ATTR_HTTP_RESPONSE_STATUS_CODE]: validation.status,
        });
      }

      sendNoStoreStatus(response, validation.status);
      return;
    }

    // Check circuit breaker and concurrency bulkhead BEFORE reading the request body
    // so open-breaker or saturated pods shed load immediately without buffering payloads.
    if (circuitBreaker.isOpen()) {
      sendNoStoreStatus(response, 503);
      return;
    }

    if (inFlightBeacons >= config.beaconMaxInFlight) {
      log.warn('Dropped Dynatrace RUM beacon due to concurrency bulkhead', {
        [ATTR_ERROR_TYPE]: 'rum_beacon_bulkhead_full',
        [ATTR_HTTP_RESPONSE_STATUS_CODE]: 503,
      });
      sendNoStoreStatus(response, 503);
      return;
    }

    inFlightBeacons += 1;

    const deadlineEpochMs = Temporal.Now.instant().epochMilliseconds + config.proxyTimeoutMs;
    const disconnectController = new AbortController();

    const onResponseClose = () => {
      if (!response.writableFinished) {
        disconnectController.abort();
      }
    };

    response.once('close', onResponseClose);

    try {
      const bodyResult = await readBeaconRequestBodyOrRespond(request, response, config.beaconMaxBodyBytes, config.proxyTimeoutMs, log);

      if (!bodyResult.ok) {
        return;
      }

      const remainingUpstreamTimeoutMs = deadlineEpochMs - Temporal.Now.instant().epochMilliseconds;

      if (remainingUpstreamTimeoutMs <= 0) {
        sendNoStoreStatus(response, 504);
        return;
      }

      const upstreamUrl = new URL(config.beaconUrl.href);
      upstreamUrl.search = validation.rawQuery;

      const outboundHeaders = buildOutboundBeaconHeaders({
        method: request.method,
        userAgent: request.get('user-agent'),
        referer: request.get('referer'),
        dtReferer: request.get('x-dtreferer'),
        dnt: request.get('dnt'),
        clientIp: request.ip ?? request.socket.remoteAddress,
      });

      const upstreamResponse = await fetchUpstream(upstreamUrl, {
        method: request.method,
        headers: outboundHeaders,
        ...(bodyResult.body !== undefined ? { body: bodyResult.body } : {}),
        redirect: 'manual',
        signal: AbortSignal.any([AbortSignal.timeout(remainingUpstreamTimeoutMs), disconnectController.signal]),
      });

      let responseText: string | undefined;

      if (upstreamResponse.status === 200) {
        const readResult = await readBoundedResponseText(upstreamResponse, MAX_BEACON_RESPONSE_BYTES);

        if (!readResult.ok) {
          const opened = circuitBreaker.recordFailure();
          log.warn(opened ? 'Dynatrace RUM beacon circuit breaker opened' : 'Dynatrace RUM beacon upstream response exceeded size limit', {
            [ATTR_ERROR_TYPE]: 'rum_beacon_upstream_response_too_large',
            [ATTR_HTTP_RESPONSE_STATUS_CODE]: 502,
          });
          sendNoStoreStatus(response, 502);
          return;
        }

        responseText = readResult.text;
      } else {
        await upstreamResponse.body?.cancel();
      }

      const outcome = classifyBeaconUpstreamResponse(upstreamResponse.status, responseText);

      switch (outcome.kind) {
        case 'ok': {
          circuitBreaker.recordSuccess();
          sendNoStoreText(response, 200, outcome.body);
          return;
        }

        case 'rejected': {
          circuitBreaker.recordSuccess();
          log.warn('Dynatrace RUM beacon rejected by upstream forwarder', {
            [ATTR_ERROR_TYPE]: 'rum_beacon_rejected',
            [ATTR_HTTP_RESPONSE_STATUS_CODE]: 200,
          });
          sendNoStoreText(response, 200, outcome.body);
          return;
        }

        case 'redirect': {
          circuitBreaker.recordFailure();
          log.warn('Rejected redirect response from Dynatrace RUM beacon endpoint', {
            [ATTR_ERROR_TYPE]: 'rum_beacon_upstream_redirect',
            [ATTR_HTTP_RESPONSE_STATUS_CODE]: 502,
          });
          sendNoStoreStatus(response, 502);
          return;
        }

        case 'unexpected_status': {
          const opened = outcome.isInfraFailure ? circuitBreaker.recordFailure() : false;
          log.warn(opened ? 'Dynatrace RUM beacon circuit breaker opened' : 'Dynatrace RUM beacon upstream returned unexpected status', {
            [ATTR_ERROR_TYPE]: opened ? 'rum_beacon_circuit_open' : 'rum_beacon_upstream_error',
            [ATTR_HTTP_RESPONSE_STATUS_CODE]: outcome.status,
          });
          sendNoStoreStatus(response, 502);
          return;
        }

        case 'invalid_body': {
          const opened = circuitBreaker.recordFailure();
          log.warn(opened ? 'Dynatrace RUM beacon circuit breaker opened' : 'Dynatrace RUM beacon upstream returned unrecognized body', {
            [ATTR_ERROR_TYPE]: opened ? 'rum_beacon_circuit_open' : 'rum_beacon_upstream_invalid_body',
            [ATTR_HTTP_RESPONSE_STATUS_CODE]: 502,
          });
          sendNoStoreStatus(response, 502);
          return;
        }
      }
    } catch {
      if (disconnectController.signal.aborted) {
        return;
      }

      const opened = circuitBreaker.recordFailure();
      log.warn(opened ? 'Dynatrace RUM beacon circuit breaker opened' : 'Dynatrace RUM beacon forwarding failed', {
        [ATTR_ERROR_TYPE]: opened ? 'rum_beacon_circuit_open' : 'rum_beacon_forward_failed',
        [ATTR_HTTP_RESPONSE_STATUS_CODE]: 502,
      });
      sendNoStoreStatus(response, 502);
    } finally {
      response.off('close', onResponseClose);
      inFlightBeacons -= 1;
    }
  };
}
