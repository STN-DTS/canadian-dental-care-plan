import { ATTR_ERROR_TYPE, ATTR_HTTP_RESPONSE_STATUS_CODE } from '@opentelemetry/semantic-conventions';
import type { RequestHandler } from 'express';
import { createHash } from 'node:crypto';

import { getOrSet } from '~/.server/caching/cache';
import type { GlobalCache } from '~/.server/caching/cache';
import { sendNoStoreStatus } from '~/.server/express-server/dynatrace-rum/http-responses';
import { MAX_AGENT_SCRIPT_BYTES, MIN_AGENT_SCRIPT_BYTES, rewriteDynatraceCompleteScriptForProxy, validateDynatraceAgentScript } from '~/.server/express-server/dynatrace-rum/protocol';
import { validateAgentScriptRequest } from '~/.server/express-server/dynatrace-rum/request-guards';
import { readBoundedResponseText } from '~/.server/express-server/dynatrace-rum/stream-readers';
import type { FetchFn } from '~/.server/http/http-client';
import { createLogger } from '~/.server/logging';
import type { DynatraceRumEnabledSettings } from '~/.server/web/configs/dynatrace-rum-config';

const MIN_AGENT_GRACE_MS = 24 * 60 * 60 * 1000;
const DEFAULT_AGENT_FAILURE_BACKOFF_MS = 15_000;
const AGENT_BROWSER_CACHE_CONTROL = 'public, max-age=3600';

interface CachedAgentAsset {
  readonly body: string;
  readonly etag: string;
}

class UpstreamNotFoundError extends Error {
  constructor() {
    super('Upstream agent script not found');
    this.name = 'UpstreamNotFoundError';
  }
}

class UpstreamBackoffError extends Error {
  constructor() {
    super('Upstream agent fetch skipped during failure backoff');
    this.name = 'UpstreamBackoffError';
  }
}

/** Narrow settings slice required by {@link createRumAgentScriptHandler} (ISP). */
export type RumAgentScriptConfig = Pick<DynatraceRumEnabledSettings, 'completeScriptUrl' | 'agentCacheTtlSeconds' | 'proxyTimeoutMs'>;

/** Narrow cache abstraction required by {@link createRumAgentScriptHandler} (DIP/ISP). */
export type RumAgentScriptCache = Pick<GlobalCache, 'getOrSet'>;

/** Dependencies required to construct the `/metrics/lib.js` route handler. */
export interface RumAgentScriptHandlerDependencies {
  /** Narrow Dynatrace RUM agent script settings. */
  readonly config: RumAgentScriptConfig;
  /** Shared cache storing the rewritten `_complete.js` bundle. */
  readonly agentCache: RumAgentScriptCache;
  /** Upstream fetch function bound to the dedicated RUM pool. */
  readonly fetchUpstream: FetchFn;
  /** Minimum byte length accepted when validating upstream `_complete.js` responses. */
  readonly minAgentScriptBytes?: number;
  /** Cold-start failure backoff (ms) preventing repeated upstream hits during outages. */
  readonly failureBackoffMs?: number;
}

/**
 * Fetches, validates, and rewrites the upstream `_complete.js` bundle for same-origin delivery.
 * Kept strictly pure of Express `Request`/`Response` objects so BentoCache background SWR
 * and client disconnects can never deadlock or throw `ERR_HTTP_HEADERS_SENT`.
 */
async function fetchAndRewriteCompleteScript(config: RumAgentScriptConfig, fetchUpstream: FetchFn, minAgentScriptBytes: number): Promise<CachedAgentAsset> {
  const upstreamResponse = await fetchUpstream(config.completeScriptUrl, {
    method: 'GET',
    redirect: 'manual',
    signal: AbortSignal.timeout(config.proxyTimeoutMs),
  });

  if (upstreamResponse.status === 404) {
    await upstreamResponse.body?.cancel();
    throw new UpstreamNotFoundError();
  }

  if (upstreamResponse.status !== 200) {
    await upstreamResponse.body?.cancel();
    throw new Error(`Unexpected upstream status ${upstreamResponse.status}`);
  }

  const contentType = upstreamResponse.headers.get('content-type');
  const readResult = await readBoundedResponseText(upstreamResponse, MAX_AGENT_SCRIPT_BYTES);

  if (!readResult.ok) {
    throw new Error('Upstream agent script exceeded allowed size');
  }

  if (!validateDynatraceAgentScript(readResult.text, contentType, minAgentScriptBytes)) {
    throw new Error('Upstream agent script failed content validation');
  }

  const rewrittenBody = rewriteDynatraceCompleteScriptForProxy(readResult.text);

  if (!rewrittenBody) {
    throw new Error('Upstream _complete.js did not contain an embedded Dynatrace config literal');
  }

  const etag = `"${createHash('sha256').update(rewrittenBody, 'utf8').digest('hex')}"`;
  return { body: rewrittenBody, etag };
}

/**
 * Creates the named Express handler serving `GET|HEAD /metrics/lib.js`.
 *
 * Caches the rewritten `_complete.js` bundle in shared BentoCache with 24h grace, applies
 * cold-start failure backoff during outages, and supports conditional `ETag` (`304`) and `HEAD`.
 *
 * @param deps - Config, shared cache, and upstream fetch dependencies.
 * @returns Named Express request handler (`rumAgentScriptHandler`).
 */
export function createRumAgentScriptHandler(deps: RumAgentScriptHandlerDependencies): RequestHandler {
  const { config, agentCache, fetchUpstream } = deps;
  const minAgentScriptBytes = deps.minAgentScriptBytes ?? MIN_AGENT_SCRIPT_BYTES;
  const failureBackoffMs = deps.failureBackoffMs ?? DEFAULT_AGENT_FAILURE_BACKOFF_MS;
  const log = createLogger('express/dynatrace-rum/agent-script-handler');

  let nextRetryAtEpochMs = 0;

  return async function rumAgentScriptHandler(request, response) {
    const validation = validateAgentScriptRequest(request);

    if (!validation.ok) {
      if (validation.allow) {
        response.setHeader('Allow', validation.allow);
      }

      sendNoStoreStatus(response, validation.status);
      return;
    }

    const ttlMs = config.agentCacheTtlSeconds * 1000;
    const graceMs = Math.max(ttlMs, MIN_AGENT_GRACE_MS);

    try {
      const asset = await getOrSet<CachedAgentAsset>(agentCache, {
        key: [config.completeScriptUrl.href],
        ttl: ttlMs,
        grace: graceMs,
        factory: async () => {
          // Enforce backoff inside BentoCache's per-key mutex so concurrent cold misses queued on
          // the lock fail immediately instead of running N sequential upstream fetches.
          if (Temporal.Now.instant().epochMilliseconds < nextRetryAtEpochMs) {
            throw new UpstreamBackoffError();
          }

          try {
            const fetched = await fetchAndRewriteCompleteScript(config, fetchUpstream, minAgentScriptBytes);
            nextRetryAtEpochMs = 0;
            return fetched;
          } catch (error) {
            nextRetryAtEpochMs = Temporal.Now.instant().epochMilliseconds + failureBackoffMs;
            throw error;
          }
        },
      });

      // Delegate conditional ETag (`304`, weak ETags, lists, `*`) and `HEAD` body suppression to Express.
      response.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      response.setHeader('Cache-Control', AGENT_BROWSER_CACHE_CONTROL);
      response.setHeader('ETag', asset.etag);
      response.status(200).send(asset.body);
    } catch (error) {
      if (error instanceof UpstreamBackoffError) {
        sendNoStoreStatus(response, 502);
        return;
      }

      if (error instanceof UpstreamNotFoundError) {
        log.warn('Dynatrace RUM agent script not found upstream', {
          [ATTR_ERROR_TYPE]: 'rum_agent_not_found',
          [ATTR_HTTP_RESPONSE_STATUS_CODE]: 404,
        });
        sendNoStoreStatus(response, 404);
        return;
      }

      log.warn('Failed to retrieve Dynatrace RUM agent script from upstream', {
        [ATTR_ERROR_TYPE]: 'rum_agent_fetch_failed',
        [ATTR_HTTP_RESPONSE_STATUS_CODE]: 502,
      });
      sendNoStoreStatus(response, 502);
    }
  };
}
