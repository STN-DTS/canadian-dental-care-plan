/**
 * Composition root for the isolated Express reverse proxy serving Dynatrace Classic (Managed)
 * Real User Monitoring (RUM) behind generic same-origin `/metrics/*` routes:
 *
 * - `GET|HEAD /metrics/lib.js` -> {@link createRumAgentScriptHandler}
 * - `POST|GET /metrics/collect` -> {@link createRumBeaconRelayHandler}
 *
 * Pure privacy, protocol, request-guard, and resilience logic live in focused SRP modules under
 * `dynatrace-rum/` so every layer can be read and unit-tested independently.
 */
import { ATTR_ERROR_TYPE, ATTR_URL_PATH } from '@opentelemetry/semantic-conventions';
import compression from 'compression';
import { Option } from 'effect';
import express from 'express';
import type { RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import { Pool, fetch as undiciFetch } from 'undici';

import type { CacheFactory } from '~/.server/caching/cache-factory';
import { DefaultCacheFactory } from '~/.server/caching/cache-factory';
import { createRumAgentScriptHandler } from '~/.server/express-server/dynatrace-rum/agent-script-handler';
import { createRumBeaconRelayHandler } from '~/.server/express-server/dynatrace-rum/beacon-relay-handler';
import { BeaconCircuitBreaker, DEFAULT_CIRCUIT_BREAKER_FAILURE_THRESHOLD, DEFAULT_CIRCUIT_BREAKER_OPEN_MS } from '~/.server/express-server/dynatrace-rum/circuit-breaker';
import { sendNoStoreStatus } from '~/.server/express-server/dynatrace-rum/http-responses';
import { resolveIpRateLimitKey } from '~/.server/express-server/dynatrace-rum/privacy';
import { DYNATRACE_RUM_BEACON_PUBLIC_PATH, DYNATRACE_RUM_PROXY_MOUNT_PATH, DYNATRACE_RUM_SCRIPT_PUBLIC_PATH } from '~/.server/express-server/dynatrace-rum/protocol';
import { createSecurityHeadersMiddleware } from '~/.server/express-server/middleware';
import type { FetchFn } from '~/.server/http/http-client';
import { createLogger } from '~/.server/logging';
import type { DynatraceRumConfig } from '~/.server/web/configs/dynatrace-rum-config';

export { DYNATRACE_RUM_BEACON_PUBLIC_PATH, DYNATRACE_RUM_PROXY_MOUNT_PATH, DYNATRACE_RUM_SCRIPT_PUBLIC_PATH };

const DEFAULT_CONNECT_TIMEOUT_MS = 750;

/**
 * Optional dependency and threshold overrides for {@link createDynatraceRumProxy} (primarily for testing).
 */
export interface DynatraceRumProxyOptions {
  /** Cache factory supplying the shared `DYNATRACE_RUM_AGENT` cache (defaults to {@link DefaultCacheFactory}). */
  readonly cacheFactory?: CacheFactory;
  /** Custom Undici-compatible fetch function overriding the dedicated upstream pool. */
  readonly fetchFn?: FetchFn;
  /** Disables the per-IP beacon rate limiter when `true`. */
  readonly disableRateLimit?: boolean;
  /** Minimum byte length accepted for upstream `_complete.js` validation (defaults to 10 KiB). */
  readonly minAgentScriptBytes?: number;
  /** Consecutive upstream beacon failures required to open the circuit breaker (defaults to 5). */
  readonly circuitBreakerFailureThreshold?: number;
  /** Duration (ms) the beacon circuit breaker remains open before allowing one half-open probe (defaults to 30000). */
  readonly circuitBreakerOpenMs?: number;
  /** Cold-start failure backoff (ms) after an upstream `_complete.js` fetch failure (defaults to 15000). */
  readonly agentFailureBackoffMs?: number;
}

/**
 * Handle returned inside `Option.some(...)` by {@link createDynatraceRumProxy} when Dynatrace RUM is enabled.
 */
export interface DynatraceRumProxyHandle {
  /** Isolated Express router to mount at {@link DYNATRACE_RUM_PROXY_MOUNT_PATH}. */
  readonly router: express.Router;
  /** Gracefully closes the dedicated Undici upstream connection pool during server shutdown. */
  readonly close: () => Promise<void>;
}

/**
 * Creates a dedicated per-IP rate limiter for `/metrics/collect` isolated from the application's
 * Redis session and applicant quota pools.
 */
function createRumRateLimitMiddleware(limit: number, disabled: boolean): RequestHandler {
  if (disabled) {
    return function rumRateLimitMiddleware(_request, _response, next) {
      next();
    };
  }

  const log = createLogger('express/dynatrace-rum-proxy/beaconRateLimit');
  const limiter = rateLimit({
    windowMs: 60_000,
    limit,
    standardHeaders: false,
    legacyHeaders: false,
    // `resolveIpRateLimitKey` normalizes and applies `ipKeyGenerator` internally; disable the
    // static source check that expects `ipKeyGenerator` literally inside `keyGenerator`.
    validate: { trustProxy: false, keyGeneratorIpFallback: false },
    keyGenerator: (request) => resolveIpRateLimitKey(request.ip ?? request.socket.remoteAddress),
    handler: (request, response) => {
      log.warn('Dynatrace RUM proxy rate limit exceeded', {
        [ATTR_ERROR_TYPE]: 'rum_proxy_rate_limit_exceeded',
        [ATTR_URL_PATH]: request.path,
      });
      sendNoStoreStatus(response, 429);
    },
  });

  return function rumRateLimitMiddleware(request, response, next) {
    return limiter(request, response, next);
  };
}

const rumNotFoundHandler: RequestHandler = function rumNotFoundHandler(_request, response) {
  sendNoStoreStatus(response, 404);
};

/**
 * Creates the isolated Express router that proxies Dynatrace Classic (Managed) `_complete.js`
 * (`/jstag/<clusterId>/<envId>/<appId>_complete.js`) and beacons (`/bf/<envId>`) behind generic
 * same-origin routes (`GET|HEAD /metrics/lib.js` and `POST|GET /metrics/collect`).
 *
 * Mount BEFORE compression, request logging, session, applicant rate-limiting, and React Router
 * so telemetry traffic never touches Redis sessions or degrades applicant flows.
 *
 * @param dynatraceRumConfig - Validated {@link DynatraceRumConfig} instance.
 * @param options - Optional cache, fetch, and resilience threshold overrides.
 * @returns `Option.some(handle)` when Dynatrace RUM is enabled, or `Option.none()` when disabled.
 */
export function createDynatraceRumProxy(dynatraceRumConfig: DynatraceRumConfig, options: DynatraceRumProxyOptions = {}): Option.Option<DynatraceRumProxyHandle> {
  if (!dynatraceRumConfig.settings.enabled) {
    return Option.none();
  }

  const config = dynatraceRumConfig.settings;
  const log = createLogger('express/dynatrace-rum-proxy');
  const cacheFactory = options.cacheFactory ?? new DefaultCacheFactory();
  const agentCache = cacheFactory.getGlobalCache('DYNATRACE_RUM_AGENT', {
    maxItems: 1,
    mode: 'shared',
  });

  const dispatcher = options.fetchFn
    ? undefined
    : new Pool(config.managedOrigin, {
        connections: config.beaconMaxInFlight,
        pipelining: 1,
        connectTimeout: Math.min(DEFAULT_CONNECT_TIMEOUT_MS, config.proxyTimeoutMs),
        headersTimeout: config.proxyTimeoutMs,
        bodyTimeout: config.proxyTimeoutMs,
      });
  const fetchUpstream: typeof undiciFetch =
    options.fetchFn ??
    (async (input, init) => {
      return await undiciFetch(input, { ...init, dispatcher });
    });

  const circuitBreaker = new BeaconCircuitBreaker(options.circuitBreakerFailureThreshold ?? DEFAULT_CIRCUIT_BREAKER_FAILURE_THRESHOLD, options.circuitBreakerOpenMs ?? DEFAULT_CIRCUIT_BREAKER_OPEN_MS);

  const rumAgentScriptHandler = createRumAgentScriptHandler({
    config,
    agentCache,
    fetchUpstream,
    minAgentScriptBytes: options.minAgentScriptBytes,
    failureBackoffMs: options.agentFailureBackoffMs,
  });

  const rumBeaconRelayHandler = createRumBeaconRelayHandler({
    config,
    circuitBreaker,
    fetchUpstream,
  });

  const beaconRateLimitMiddleware = createRumRateLimitMiddleware(config.beaconRateLimitMaxRequests, options.disableRateLimit ?? false);

  const dynatraceRumRouter = express.Router();
  dynatraceRumRouter.use(createSecurityHeadersMiddleware());
  dynatraceRumRouter.all('/lib.js', compression(), rumAgentScriptHandler);
  dynatraceRumRouter.all('/collect', beaconRateLimitMiddleware, rumBeaconRelayHandler);
  dynatraceRumRouter.use(rumNotFoundHandler);

  log.info('Configured Dynatrace RUM same-origin proxy router');

  return Option.some({
    router: dynatraceRumRouter,
    close: async () => {
      if (dispatcher) {
        log.info('Closing Dynatrace RUM proxy dispatcher');
        await dispatcher.close();
        log.info('Dynatrace RUM proxy dispatcher closed');
      }
    },
  });
}
