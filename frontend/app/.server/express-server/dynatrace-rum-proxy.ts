/**
 * Isolated Express reverse proxy for Dynatrace Classic (Managed) Real User Monitoring (RUM).
 *
 * Exposes two generic same-origin routes behind {@link DYNATRACE_RUM_PROXY_MOUNT_PATH} (`/metrics`)
 * so public browsers never contact the internal Dynatrace Managed host and never see vendor-specific
 * `/ruxitagentjs_*` or `/rb_*` paths:
 * - `GET|HEAD /metrics/lib.js`: fetches, validates, rewrites, and caches `_complete.js` in BentoCache.
 * - `POST|GET /metrics/collect`: validates same-origin and application ID, strips all browser cookies
 *   and identity headers, masks client IP (`/24` IPv4, `/48` IPv6), and forwards beacons to `/bf/<envId>`
 *   through a dedicated Undici bulkhead and circuit breaker.
 */
import { ATTR_ERROR_TYPE, ATTR_HTTP_REQUEST_METHOD, ATTR_HTTP_RESPONSE_STATUS_CODE, ATTR_URL_PATH } from '@opentelemetry/semantic-conventions';
import { Option } from 'effect';
import express from 'express';
import type { Request, RequestHandler, Response } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { createHash } from 'node:crypto';
import { isIPv4, isIPv6 } from 'node:net';
import { Pool, ProxyAgent, fetch as undiciFetch } from 'undici';
import type { Dispatcher, Response as UndiciResponse } from 'undici';

import { getOrSet } from '~/.server/caching/cache';
import type { CacheFactory } from '~/.server/caching/cache-factory';
import { DefaultCacheFactory } from '~/.server/caching/cache-factory';
import { createLogger } from '~/.server/logging';
import type { DynatraceRumConfig, DynatraceRumEnabledSettings } from '~/.server/web/configs/dynatrace-rum-config';

/** Mount prefix for the isolated same-origin RUM proxy router. */
export const DYNATRACE_RUM_PROXY_MOUNT_PATH = '/metrics';

/** Public same-origin URL path serving the rewritten Dynatrace `_complete.js` monitoring bundle. */
export const DYNATRACE_RUM_SCRIPT_PUBLIC_PATH = `${DYNATRACE_RUM_PROXY_MOUNT_PATH}/lib.js`;

/** Public same-origin URL path accepting Dynatrace RUM beacons and relaying them to `/bf/<envId>`. */
export const DYNATRACE_RUM_BEACON_PUBLIC_PATH = `${DYNATRACE_RUM_PROXY_MOUNT_PATH}/collect`;

const RAW_METRICS_PATH_REGEX = /^\/metrics\/(?:lib\.js|collect)$/;
const AGENT_SCRIPT_VERSION_QUERY_REGEX = /^\?v=[A-Za-z0-9._-]{1,64}$/;
const JAVASCRIPT_CONTENT_TYPE_REGEX = /^(?:application|text)\/(?:x-)?javascript\b/i;
const DYNATRACE_AGENT_MARKER_REGEX = /\b(?:dT_|ruxit|dtConfig)\b/;
const QUOTED_STRING_LITERAL_REGEX = /"([^"\\]+)"/g;
const DYNATRACE_APP_TOKEN_REGEX = /^app=[0-9a-f]{12,16}$/;
const ALLOWED_BEACON_TYPES = new Set(['js', 'js2', 'js3']);
const IPV4_WITH_PORT_REGEX = /^(\d{1,3}(?:\.\d{1,3}){3}):\d{1,5}$/;
const BRACKETED_IPV6_WITH_PORT_REGEX = /^\[([^\]]+)\](?::\d{1,5})?$/;

function hasControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);

    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }

  return false;
}

const MIN_AGENT_SCRIPT_BYTES = 10 * 1024;
const MAX_AGENT_SCRIPT_BYTES = 512 * 1024;
const MAX_AGENT_CONCURRENT_FETCHES = 2;
const MIN_AGENT_GRACE_MS = 24 * 60 * 60 * 1000;
const DEFAULT_AGENT_FAILURE_BACKOFF_MS = 15_000;
const MAX_BEACON_QUERY_BYTES = 4096;
const MAX_BEACON_RESPONSE_BYTES = 16 * 1024;
const MAX_USER_AGENT_LENGTH = 512;
const DEFAULT_CONNECT_TIMEOUT_MS = 750;
const DEFAULT_CIRCUIT_BREAKER_FAILURE_THRESHOLD = 5;
const DEFAULT_CIRCUIT_BREAKER_OPEN_MS = 30_000;

/**
 * Optional dependency and threshold overrides for {@link createDynatraceRumProxy} (primarily for testing).
 */
export interface DynatraceRumProxyOptions {
  /** Cache factory supplying the shared `DYNATRACE_RUM_AGENT` cache (defaults to {@link DefaultCacheFactory}). */
  readonly cacheFactory?: CacheFactory;
  /** Custom Undici-compatible fetch function overriding the dedicated upstream dispatcher. */
  readonly fetchFn?: typeof undiciFetch;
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
 * Handle returned by {@link createDynatraceRumProxy} when Dynatrace RUM is enabled.
 */
export interface DynatraceRumProxyHandle {
  /** Express router to mount at {@link DYNATRACE_RUM_PROXY_MOUNT_PATH}. */
  readonly router: express.Router;
  /** Gracefully closes the dedicated Undici upstream connection pool/proxy agent during server shutdown. */
  readonly close: () => Promise<void>;
}

interface CachedAgentAsset {
  readonly body: string;
  readonly etag: string;
}

class PayloadTooLargeError extends Error {
  constructor() {
    super('Request body exceeded allowed limit');
    this.name = 'PayloadTooLargeError';
  }
}

class RequestBodyTimeoutError extends Error {
  constructor() {
    super('Request body read timed out');
    this.name = 'RequestBodyTimeoutError';
  }
}

class UpstreamResponseTooLargeError extends Error {
  constructor() {
    super('Upstream response exceeded allowed limit');
    this.name = 'UpstreamResponseTooLargeError';
  }
}

class UpstreamNotFoundError extends Error {
  constructor() {
    super('Upstream agent script not found');
    this.name = 'UpstreamNotFoundError';
  }
}

class UpstreamAgentFetchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UpstreamAgentFetchError';
  }
}

/**
 * Strips optional proxy `:port` suffixes (such as Azure Application Gateway `198.51.100.42:54321`
 * or `[2001:db8::1]:54321`) and unwraps IPv4-mapped IPv6 (`::ffff:a.b.c.d`) addresses.
 *
 * @param rawIp - Raw client IP string from Express or socket metadata.
 * @returns Normalized IPv4 or IPv6 literal, or `undefined` when missing or unparseable.
 */
function normalizeClientIp(rawIp: string | undefined): string | undefined {
  if (!rawIp) {
    return undefined;
  }

  let candidate = rawIp.trim();

  const bracketedMatch = BRACKETED_IPV6_WITH_PORT_REGEX.exec(candidate);

  if (bracketedMatch?.[1]) {
    candidate = bracketedMatch[1];
  } else {
    const ipv4PortMatch = IPV4_WITH_PORT_REGEX.exec(candidate);

    if (ipv4PortMatch?.[1]) {
      candidate = ipv4PortMatch[1];
    }
  }

  const ipv4Mapped = candidate.toLowerCase().startsWith('::ffff:') ? candidate.slice(7) : undefined;
  const normalized = ipv4Mapped && isIPv4(ipv4Mapped) ? ipv4Mapped : candidate;

  return isIPv4(normalized) || isIPv6(normalized) ? normalized : undefined;
}

/**
 * Masks a client IP address for GoC privacy before forwarding `X-Forwarded-For` to Dynatrace:
 * - IPv4 (including port-suffixed or IPv4-mapped IPv6 `::ffff:a.b.c.d`): zeroes the last octet (`/24`).
 * - IPv6 (including bracketed port-suffixed): retains the first 48 bits (`/48`) and zeroes the remaining 80 bits.
 *
 * @param rawIp - Raw client IP string from Express (`request.ip`) or socket remote address.
 * @returns Masked IP string suitable for `X-Forwarded-For`, or `undefined` if invalid.
 */
export function maskClientIp(rawIp: string | undefined): string | undefined {
  const normalized = normalizeClientIp(rawIp);

  if (!normalized) {
    return undefined;
  }

  if (isIPv4(normalized)) {
    const octets = normalized.split('.');
    return `${octets[0]}.${octets[1]}.${octets[2]}.0`;
  }

  const zoneStripped = normalized.split('%', 1)[0] ?? normalized;
  const expandedGroups = expandIpv6Groups(zoneStripped);

  if (!expandedGroups) {
    return undefined;
  }

  const [g0, g1, g2] = expandedGroups;

  if (g0 === '0' && g1 === '0' && g2 === '0') {
    return '::';
  }

  return `${g0}:${g1}:${g2}::`;
}

function expandIpv6Groups(address: string): readonly string[] | undefined {
  const halves = address.split('::');

  if (halves.length > 2) {
    return undefined;
  }

  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];

  // Handle IPv6 with trailing embedded IPv4 (e.g. ::192.0.2.1).
  const lastRight = right.at(-1);

  if (lastRight && isIPv4(lastRight)) {
    const octets = lastRight.split('.').map((part) => Number.parseInt(part, 10));
    right.pop();
    right.push((((octets[0] ?? 0) << 8) | (octets[1] ?? 0)).toString(16));
    right.push((((octets[2] ?? 0) << 8) | (octets[3] ?? 0)).toString(16));
  }

  const missingGroups = 8 - (left.length + right.length);

  if (halves.length === 1 && missingGroups !== 0) {
    return undefined;
  }

  if (missingGroups < 0) {
    return undefined;
  }

  const zeros = Array.from({ length: missingGroups }, () => '0');
  const full = [...left, ...zeros, ...right];

  if (full.length !== 8) {
    return undefined;
  }

  return full.map((group) => Number.parseInt(group, 16).toString(16));
}

/**
 * Strips query strings and fragments from a URL header (`Referer` / `x-dtreferer`),
 * keeping only `origin + pathname` for HTTP/HTTPS URLs.
 */
export function sanitizeRefererOriginPath(headerValue: string | undefined): string | undefined {
  if (!headerValue) {
    return undefined;
  }

  const parsed = URL.parse(headerValue.trim());

  if (!parsed || (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')) {
    return undefined;
  }

  return `${parsed.origin}${parsed.pathname}`;
}

/**
 * Rewrites `reportUrl`, `agentUri`, and `cors` inside a pipe-delimited Dynatrace config string
 * so the browser only communicates with the generic same-origin `/metrics/*` routes and sends
 * cookie-less `flavor=cors` beacons (`dtAdk`).
 */
export function rewriteDynatraceConfigForProxy(dtConfig: string, scriptPath = DYNATRACE_RUM_SCRIPT_PUBLIC_PATH, beaconPath = DYNATRACE_RUM_BEACON_PUBLIC_PATH): string {
  let hasReportUrl = false;
  let hasCors = false;
  const rewrittenTokens: string[] = [];

  for (const token of dtConfig.split('|')) {
    if (token.startsWith('reportUrl=')) {
      hasReportUrl = true;
      rewrittenTokens.push(`reportUrl=${beaconPath}`);
    } else if (token.startsWith('agentUri=')) {
      rewrittenTokens.push(`agentUri=${scriptPath}`);
    } else if (token === 'cors' || token.startsWith('cors=')) {
      hasCors = true;
      rewrittenTokens.push('cors=1');
    } else {
      rewrittenTokens.push(token);
    }
  }

  if (!hasReportUrl) {
    rewrittenTokens.push(`reportUrl=${beaconPath}`);
  }

  if (!hasCors) {
    rewrittenTokens.push('cors=1');
  }

  return rewrittenTokens.join('|');
}

/**
 * Checks whether a quoted string literal inside `_complete.js` is a pipe-delimited Dynatrace
 * configuration string (regardless of key order—for example when `uam=1|` precedes `app=`).
 */
function isDynatraceConfigLiteral(value: string): boolean {
  if (!value.includes('|')) {
    return false;
  }

  let hasAppToken = false;
  let hasReportUrl = false;

  for (const token of value.split('|')) {
    if (DYNATRACE_APP_TOKEN_REGEX.test(token)) {
      hasAppToken = true;
    } else if (token.startsWith('reportUrl=')) {
      hasReportUrl = true;
    }
  }

  return hasAppToken && hasReportUrl;
}

/**
 * Rewrites only the quoted pipe-delimited Dynatrace configuration string literals embedded in a
 * `_complete.js` bundle without modifying any surrounding JavaScript code (such as `da.agentUri=g`).
 * Handles any key ordering (including `uam=1|app=...` when user action masking is enabled).
 * Returns `undefined` when no embedded config literal is found.
 */
export function rewriteDynatraceCompleteScriptForProxy(scriptBody: string, scriptPath = DYNATRACE_RUM_SCRIPT_PUBLIC_PATH, beaconPath = DYNATRACE_RUM_BEACON_PUBLIC_PATH): string | undefined {
  let matchCount = 0;

  const rewritten = scriptBody.replaceAll(QUOTED_STRING_LITERAL_REGEX, (fullMatch, innerValue: string) => {
    if (!isDynatraceConfigLiteral(innerValue)) {
      return fullMatch;
    }

    matchCount += 1;
    return `"${rewriteDynatraceConfigForProxy(innerValue, scriptPath, beaconPath)}"`;
  });

  return matchCount > 0 ? rewritten : undefined;
}

/**
 * Rewrites any `reportUrl`, `agentUri`, or `cors=0` entries inside an upstream `OK(...)` beacon
 * response so Dynatrace `localStorage` config updates never revert the browser back to `/rb_*`.
 */
export function rewriteDynatraceBeaconResponseForProxy(responseBody: string, scriptPath = DYNATRACE_RUM_SCRIPT_PUBLIC_PATH, beaconPath = DYNATRACE_RUM_BEACON_PUBLIC_PATH): string {
  if (!responseBody.startsWith('OK(')) {
    return responseBody;
  }

  return responseBody
    .replaceAll(/reportUrl=[^|&\r\n]+/g, `reportUrl=${beaconPath}`)
    .replaceAll(/agentUri=[^|&\r\n]+/g, `agentUri=${scriptPath}`)
    .replaceAll(/(^|[|&])cors=0(?=$|[|&\r\n])/g, '$1cors=1');
}

/**
 * Validates that an upstream `/jstag/` response is genuine Dynatrace RUM JavaScript
 * and not an HTML error/login page or oversized/truncated payload.
 */
export function validateDynatraceAgentScript(body: string, contentType: string | null, minBytes = MIN_AGENT_SCRIPT_BYTES): boolean {
  if (!contentType || !JAVASCRIPT_CONTENT_TYPE_REGEX.test(contentType)) {
    return false;
  }

  const byteLength = Buffer.byteLength(body, 'utf8');

  if (byteLength < minBytes || byteLength > MAX_AGENT_SCRIPT_BYTES) {
    return false;
  }

  const trimmedStart = body.trimStart();

  if (trimmedStart.startsWith('<')) {
    return false;
  }

  return DYNATRACE_AGENT_MARKER_REGEX.test(body);
}

/**
 * Derives the canonical expected origin from the Ingress-routed `Host` header (ignoring
 * potentially spoofed leftmost `X-Forwarded-Host` values) and normalizes default ports
 * (e.g., `:443` added by Azure Application Gateway) and hostname casing via `URL.parse`.
 *
 * @param request - Incoming Express request.
 * @returns Canonical `scheme://host[:non-default-port]` origin, or `undefined` if invalid.
 */
function getExpectedOrigin(request: Request): string | undefined {
  const host = request.get('host')?.trim();

  if (!host) {
    return undefined;
  }

  const parsed = URL.parse(`${request.protocol}://${host}`);

  if (!parsed || (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')) {
    return undefined;
  }

  return parsed.origin;
}

/**
 * Validates that an incoming `/metrics/collect` beacon request originates from the same origin,
 * preventing third-party websites from draining ESDC's Dynatrace DEM license units.
 *
 * @param request - Incoming Express request.
 * @returns `true` when origin headers satisfy strict same-origin checks.
 */
function isSameOriginBeaconRequest(request: Request): boolean {
  const expectedOrigin = getExpectedOrigin(request);

  if (!expectedOrigin) {
    return false;
  }

  const secFetchSite = request.get('sec-fetch-site')?.trim().toLowerCase();

  if (secFetchSite !== undefined && secFetchSite !== 'same-origin') {
    return false;
  }

  const originHeader = request.get('origin')?.trim();
  const origin = originHeader ? URL.parse(originHeader)?.origin : undefined;

  if (originHeader !== undefined && origin !== expectedOrigin) {
    return false;
  }

  const referer = request.get('referer')?.trim();
  const refererOrigin = referer ? URL.parse(referer)?.origin : undefined;

  if (referer !== undefined && refererOrigin !== expectedOrigin) {
    return false;
  }

  if (request.method === 'GET') {
    return secFetchSite === 'same-origin' || refererOrigin === expectedOrigin;
  }

  return origin === expectedOrigin || secFetchSite === 'same-origin' || refererOrigin === expectedOrigin;
}

function isTextPlainContentType(contentType: string | undefined): boolean {
  if (!contentType) {
    return false;
  }

  const mediaType = contentType.split(';', 1)[0]?.trim().toLowerCase();
  return mediaType === 'text/plain';
}

/**
 * Validates that the beacon query string targets strictly the configured Dynatrace web
 * application (`app`) and uses an allowed JavaScript RUM beacon `type` (when present).
 *
 * @param rawQuery - Raw `?key=value...` query string from `request.originalUrl`.
 * @param expectedApplicationId - Lowercase 12–16 hex application ID from {@link DynatraceRumConfig}.
 * @returns `true` when `app` appears once and matches `expectedApplicationId` and `type` is valid.
 */
function isValidBeaconQueryForApplication(rawQuery: string, expectedApplicationId: string): boolean {
  const params = new URLSearchParams(rawQuery);
  const appValues = params.getAll('app');

  if (appValues.length !== 1 || appValues[0]?.toLowerCase() !== expectedApplicationId) {
    return false;
  }

  const typeValues = params.getAll('type');

  if (typeValues.some((value) => !ALLOWED_BEACON_TYPES.has(value))) {
    return false;
  }

  return true;
}

function resolveIpRateLimitKey(request: Request): string {
  const normalizedIp = normalizeClientIp(request.ip ?? request.socket.remoteAddress);
  const keyInput = normalizedIp ? ipKeyGenerator(normalizedIp) : 'unknown';
  return createHash('sha256').update(keyInput).digest('hex');
}

function extractValidatedRawPath(originalUrl: string): { rawPath: string; rawQuery: string } | undefined {
  const queryStart = originalUrl.indexOf('?');
  const rawPath = queryStart === -1 ? originalUrl : originalUrl.slice(0, queryStart);
  const rawQuery = queryStart === -1 ? '' : originalUrl.slice(queryStart);

  if (!RAW_METRICS_PATH_REGEX.test(rawPath)) {
    return undefined;
  }

  return { rawPath, rawQuery };
}

/**
 * Reads an incoming beacon request body up to `maxBytes` within `timeoutMs`, rejecting both
 * declared and streamed oversized payloads, slow-POST timeouts, and premature client disconnects.
 *
 * @param request - Incoming Express request stream.
 * @param maxBytes - Maximum allowed payload size in bytes.
 * @param timeoutMs - Maximum time (ms) allowed to finish reading the body.
 * @returns Complete raw body buffer.
 */
async function readBoundedRawBody(request: Request, maxBytes: number, timeoutMs: number): Promise<Buffer> {
  const declaredLength = request.get('content-length');

  if (declaredLength !== undefined) {
    const parsedLength = Number(declaredLength);

    if (!Number.isFinite(parsedLength) || parsedLength < 0) {
      throw new Error('Invalid Content-Length header');
    }

    if (parsedLength > maxBytes) {
      throw new PayloadTooLargeError();
    }
  }

  if (request.readableEnded) {
    return Buffer.alloc(0);
  }

  return await new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const timer = setTimeout(() => {
      request.pause();
      finish(() => reject(new RequestBodyTimeoutError()));
    }, timeoutMs);

    const finish = (fn: () => void) => {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(timer);
      request.off('data', onData);
      request.off('end', onEnd);
      request.off('error', onError);
      request.off('close', onClose);
      fn();
    };

    const onData = (chunk: Buffer | string) => {
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      totalBytes += buffer.byteLength;

      if (totalBytes > maxBytes) {
        request.pause();
        finish(() => reject(new PayloadTooLargeError()));
        return;
      }

      chunks.push(buffer);
    };

    const onEnd = () => finish(() => resolve(Buffer.concat(chunks, totalBytes)));
    const onError = (error: Error) => finish(() => reject(error));

    const onClose = () => {
      if (!request.complete) {
        finish(() => reject(new Error('Request stream closed before body completed')));
      }
    };

    request.on('data', onData);
    request.on('end', onEnd);
    request.on('error', onError);
    request.on('close', onClose);
  });
}

async function readBoundedResponseText(response: UndiciResponse, maxBytes: number): Promise<string> {
  if (!response.body) {
    return '';
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let exceeded = false;

  try {
    for (;;) {
      // oxlint-disable-next-line eslint/no-await-in-loop
      const { done, value } = await reader.read();

      if (done) {
        break;
      }

      totalBytes += value.byteLength;

      if (totalBytes > maxBytes) {
        exceeded = true;
        break;
      }

      chunks.push(value);
    }

    if (exceeded) {
      await reader.cancel();
      throw new UpstreamResponseTooLargeError();
    }

    return Buffer.concat(chunks, totalBytes).toString('utf8');
  } finally {
    reader.releaseLock();
  }
}

/**
 * Consecutive-failure circuit breaker with single-flight half-open probing for upstream beacon relays.
 */
class BeaconCircuitBreaker {
  private consecutiveFailures = 0;
  private openUntilEpochMs = 0;
  private halfOpenProbeInFlight = false;
  private readonly failureThreshold: number;
  private readonly openDurationMs: number;

  constructor(failureThreshold: number, openDurationMs: number) {
    this.failureThreshold = failureThreshold;
    this.openDurationMs = openDurationMs;
  }

  /** Attempts to acquire permission to send an upstream beacon (or a single half-open probe). */
  tryAcquire(): { allowed: boolean; isHalfOpenProbe: boolean } {
    const nowEpochMs = Temporal.Now.instant().epochMilliseconds;

    if (this.openUntilEpochMs === 0) {
      return { allowed: true, isHalfOpenProbe: false };
    }

    if (nowEpochMs < this.openUntilEpochMs) {
      return { allowed: false, isHalfOpenProbe: false };
    }

    if (this.halfOpenProbeInFlight) {
      return { allowed: false, isHalfOpenProbe: false };
    }

    this.halfOpenProbeInFlight = true;
    return { allowed: true, isHalfOpenProbe: true };
  }

  /** Records a confirmed upstream success and closes the breaker. */
  recordSuccess(isHalfOpenProbe: boolean): void {
    this.consecutiveFailures = 0;
    this.openUntilEpochMs = 0;

    if (isHalfOpenProbe) {
      this.halfOpenProbeInFlight = false;
    }
  }

  /**
   * Releases a half-open probe slot without closing or resetting the breaker when a request
   * is aborted locally (e.g., client disconnect or local bulkhead saturation) before upstream responds.
   */
  cancelHalfOpenProbe(): void {
    this.halfOpenProbeInFlight = false;
  }

  /** Records an upstream failure and opens (or re-opens) the breaker when the threshold is reached. */
  recordFailure(isHalfOpenProbe: boolean): boolean {
    const nowEpochMs = Temporal.Now.instant().epochMilliseconds;

    if (isHalfOpenProbe) {
      this.halfOpenProbeInFlight = false;
      this.openUntilEpochMs = nowEpochMs + this.openDurationMs;
      return true;
    }

    this.consecutiveFailures += 1;

    if (this.consecutiveFailures >= this.failureThreshold) {
      this.openUntilEpochMs = nowEpochMs + this.openDurationMs;
      return true;
    }

    return false;
  }
}

function createDedicatedRumDispatcher(settings: DynatraceRumEnabledSettings): Dispatcher {
  const connectTimeout = Math.min(DEFAULT_CONNECT_TIMEOUT_MS, settings.proxyTimeoutMs);

  if (settings.httpProxyUrl) {
    const normalizedProxyUrl = new URL(settings.httpProxyUrl);
    return new ProxyAgent({
      uri: normalizedProxyUrl.href,
      connections: settings.beaconMaxInFlight,
      pipelining: 1,
      connectTimeout,
      proxyTls: { timeout: settings.proxyTimeoutMs },
    });
  }

  return new Pool(settings.managedOrigin, {
    connections: settings.beaconMaxInFlight,
    pipelining: 1,
    connectTimeout,
    headersTimeout: settings.proxyTimeoutMs,
    bodyTimeout: settings.proxyTimeoutMs,
  });
}

function createRumSecurityHeadersMiddleware(): RequestHandler {
  return function rumSecurityHeadersMiddleware(_request, response, next) {
    response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    response.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    response.setHeader('Server', 'webserver');
    response.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Frame-Options', 'deny');
    next();
  };
}

function createRumRateLimitMiddleware(name: string, limit: number, disabled: boolean): RequestHandler {
  if (disabled) {
    return function rumNoopRateLimitMiddleware(_request, _response, next) {
      next();
    };
  }

  const log = createLogger(`express/dynatrace-rum-proxy/${name}`);
  const limiter = rateLimit({
    windowMs: 60_000,
    limit,
    standardHeaders: false,
    legacyHeaders: false,
    validate: { trustProxy: false },
    keyGenerator: resolveIpRateLimitKey,
    handler: (request, response) => {
      log.warn('Dynatrace RUM proxy rate limit exceeded', {
        [ATTR_ERROR_TYPE]: 'rum_proxy_rate_limit_exceeded',
        [ATTR_URL_PATH]: request.path,
      });
      response.setHeader('Cache-Control', 'no-store');
      response.status(429).end();
    },
  });

  return function rumRateLimitMiddleware(request, response, next) {
    return limiter(request, response, next);
  };
}

function sendNoStoreStatus(response: Response, statusCode: number): void {
  response.setHeader('Cache-Control', 'no-store');
  response.status(statusCode).end();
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

  const dispatcher = options.fetchFn ? undefined : createDedicatedRumDispatcher(config);
  const fetchUpstream: typeof undiciFetch =
    options.fetchFn ??
    (async (input, init) => {
      return await undiciFetch(input, { ...init, dispatcher });
    });

  const minAgentScriptBytes = options.minAgentScriptBytes ?? MIN_AGENT_SCRIPT_BYTES;
  const agentFailureBackoffMs = options.agentFailureBackoffMs ?? DEFAULT_AGENT_FAILURE_BACKOFF_MS;
  const disableRateLimit = options.disableRateLimit ?? false;
  const circuitBreaker = new BeaconCircuitBreaker(options.circuitBreakerFailureThreshold ?? DEFAULT_CIRCUIT_BREAKER_FAILURE_THRESHOLD, options.circuitBreakerOpenMs ?? DEFAULT_CIRCUIT_BREAKER_OPEN_MS);

  let inFlightBeacons = 0;
  let inFlightAgentFetches = 0;
  let hasWarmAgentAsset = false;
  let nextAgentRetryAtEpochMs = 0;

  const beaconRateLimitMiddleware = createRumRateLimitMiddleware('beaconRateLimit', config.beaconRateLimitMaxRequests, disableRateLimit);

  /**
   * Serves the cached, proxy-rewritten `_complete.js` monitoring bundle on `GET|HEAD /metrics/lib.js`.
   * Keeps the BentoCache `factory` strictly pure (no Express `response` interaction) so background SWR
   * and client disconnects can never deadlock or throw `ERR_HTTP_HEADERS_SENT`.
   */
  const rumAgentScriptHandler: RequestHandler = async function rumAgentScriptHandler(request, response) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.setHeader('Allow', 'GET, HEAD');
      sendNoStoreStatus(response, 405);
      return;
    }

    const validatedPath = extractValidatedRawPath(request.originalUrl);

    // Allow either a bare `/metrics/lib.js` request or a single `?v=<BUILD_REVISION>` cache-buster
    // matching `/api/locales`; the server cache key stays fixed so `?v=` cannot fragment BentoCache.
    if (!validatedPath || (validatedPath.rawQuery !== '' && !AGENT_SCRIPT_VERSION_QUERY_REGEX.test(validatedPath.rawQuery))) {
      sendNoStoreStatus(response, 400);
      return;
    }

    // During cold-start outages (no cached asset yet), fail fast during backoff so requests don't hammer Dynatrace.
    const nowEpochMs = Temporal.Now.instant().epochMilliseconds;

    if (!hasWarmAgentAsset && nowEpochMs < nextAgentRetryAtEpochMs) {
      sendNoStoreStatus(response, 502);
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
          if (inFlightAgentFetches >= MAX_AGENT_CONCURRENT_FETCHES) {
            throw new UpstreamAgentFetchError('Agent upstream fetch concurrency saturated');
          }

          inFlightAgentFetches += 1;

          try {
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
              throw new UpstreamAgentFetchError(`Unexpected upstream status ${upstreamResponse.status}`);
            }

            const contentType = upstreamResponse.headers.get('content-type');
            const rawBody = await readBoundedResponseText(upstreamResponse, MAX_AGENT_SCRIPT_BYTES);

            if (!validateDynatraceAgentScript(rawBody, contentType, minAgentScriptBytes)) {
              throw new UpstreamAgentFetchError('Upstream agent script failed content validation');
            }

            const rewrittenBody = rewriteDynatraceCompleteScriptForProxy(rawBody);

            if (!rewrittenBody) {
              throw new UpstreamAgentFetchError('Upstream _complete.js did not contain an embedded Dynatrace config literal');
            }

            const etag = `"${createHash('sha256').update(rewrittenBody, 'utf8').digest('hex')}"`;
            return { body: rewrittenBody, etag };
          } finally {
            inFlightAgentFetches -= 1;
          }
        },
      });

      hasWarmAgentAsset = true;
      nextAgentRetryAtEpochMs = 0;

      // Unversioned `/metrics/lib.js` uses a bounded browser TTL + ETag revalidation so agent upgrades propagate cleanly.
      response.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      response.setHeader('Cache-Control', 'public, max-age=3600');
      response.setHeader('ETag', asset.etag);

      if (request.get('if-none-match')?.trim() === asset.etag) {
        response.status(304).end();
        return;
      }

      if (request.method === 'HEAD') {
        response.setHeader('Content-Length', String(Buffer.byteLength(asset.body, 'utf8')));
        response.status(200).end();
        return;
      }

      response.status(200).send(asset.body);
    } catch (error) {
      nextAgentRetryAtEpochMs = Temporal.Now.instant().epochMilliseconds + agentFailureBackoffMs;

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

  /**
   * Relays same-origin `POST|GET /metrics/collect` RUM beacons to Dynatrace Managed `/bf/<envId>`
   * after enforcing origin, application ID, Content-Type, circuit breaker, bulkhead, and privacy filters.
   */
  const rumBeaconRelayHandler: RequestHandler = async function rumBeaconRelayHandler(request, response) {
    if (request.method !== 'GET' && request.method !== 'POST') {
      response.setHeader('Allow', 'GET, POST');
      sendNoStoreStatus(response, 405);
      return;
    }

    if (!isSameOriginBeaconRequest(request)) {
      log.warn('Rejected cross-origin Dynatrace RUM beacon request', {
        [ATTR_ERROR_TYPE]: 'rum_beacon_origin_rejected',
        [ATTR_HTTP_REQUEST_METHOD]: request.method,
        [ATTR_HTTP_RESPONSE_STATUS_CODE]: 403,
      });
      sendNoStoreStatus(response, 403);
      return;
    }

    const validatedPath = extractValidatedRawPath(request.originalUrl);

    if (!validatedPath) {
      sendNoStoreStatus(response, 400);
      return;
    }

    const { rawQuery } = validatedPath;

    if (rawQuery.length <= 1 || Buffer.byteLength(rawQuery, 'utf8') > MAX_BEACON_QUERY_BYTES || hasControlCharacters(rawQuery) || !isValidBeaconQueryForApplication(rawQuery, config.applicationId)) {
      sendNoStoreStatus(response, 400);
      return;
    }

    if (request.method === 'GET') {
      const contentLength = Number(request.get('content-length') ?? '0');

      if (contentLength > 0 || request.get('transfer-encoding') !== undefined) {
        sendNoStoreStatus(response, 400);
        return;
      }
    } else if (!isTextPlainContentType(request.get('content-type'))) {
      sendNoStoreStatus(response, 415);
      return;
    }

    // Acquire circuit breaker and concurrency bulkhead BEFORE reading the request body
    // so open-breaker or saturated pods shed load immediately without buffering payloads.
    const breakerAttempt = circuitBreaker.tryAcquire();

    if (!breakerAttempt.allowed) {
      sendNoStoreStatus(response, 503);
      return;
    }

    if (inFlightBeacons >= config.beaconMaxInFlight) {
      if (breakerAttempt.isHalfOpenProbe) {
        circuitBreaker.cancelHalfOpenProbe();
      }

      log.warn('Dropped Dynatrace RUM beacon due to concurrency bulkhead', {
        [ATTR_ERROR_TYPE]: 'rum_beacon_bulkhead_full',
        [ATTR_HTTP_RESPONSE_STATUS_CODE]: 503,
      });
      sendNoStoreStatus(response, 503);
      return;
    }

    inFlightBeacons += 1;

    const disconnectController = new AbortController();

    const onResponseClose = () => {
      if (!response.writableFinished) {
        disconnectController.abort();
      }
    };

    response.once('close', onResponseClose);

    try {
      let requestBody: Buffer | undefined;

      if (request.method === 'POST') {
        try {
          requestBody = await readBoundedRawBody(request, config.beaconMaxBodyBytes, config.proxyTimeoutMs);
        } catch (error) {
          if (breakerAttempt.isHalfOpenProbe) {
            circuitBreaker.cancelHalfOpenProbe();
          }

          if (error instanceof PayloadTooLargeError) {
            log.warn('Rejected oversized Dynatrace RUM beacon payload', {
              [ATTR_ERROR_TYPE]: 'rum_beacon_payload_too_large',
              [ATTR_HTTP_RESPONSE_STATUS_CODE]: 413,
            });
            response.setHeader('Connection', 'close');
            sendNoStoreStatus(response, 413);
            return;
          }

          if (error instanceof RequestBodyTimeoutError) {
            sendNoStoreStatus(response, 408);
            return;
          }

          sendNoStoreStatus(response, 400);
          return;
        }
      }

      const upstreamUrl = new URL(config.beaconUrl.href);
      upstreamUrl.search = rawQuery;

      // Strict privacy allowlist: never forward Cookie, Authorization, Origin, or oauth2-proxy identity headers.
      const outboundHeaders: Record<string, string> = {};

      if (request.method === 'POST') {
        outboundHeaders['Content-Type'] = 'text/plain; charset=utf-8';
      }

      const userAgent = request.get('user-agent')?.trim();

      if (userAgent && !hasControlCharacters(userAgent)) {
        outboundHeaders['User-Agent'] = userAgent.slice(0, MAX_USER_AGENT_LENGTH);
      }

      const sanitizedReferer = sanitizeRefererOriginPath(request.get('referer'));

      if (sanitizedReferer) {
        outboundHeaders.Referer = sanitizedReferer;
      }

      const sanitizedDtReferer = sanitizeRefererOriginPath(request.get('x-dtreferer'));

      if (sanitizedDtReferer) {
        outboundHeaders['x-dtreferer'] = sanitizedDtReferer;
      }

      const dnt = request.get('dnt')?.trim();

      if (dnt === '1' || dnt === '0') {
        outboundHeaders.DNT = dnt;
      }

      const maskedIp = maskClientIp(request.ip ?? request.socket.remoteAddress);

      if (maskedIp) {
        outboundHeaders['X-Forwarded-For'] = maskedIp;
      }

      const upstreamResponse = await fetchUpstream(upstreamUrl, {
        method: request.method,
        headers: outboundHeaders,
        ...(requestBody !== undefined ? { body: requestBody } : {}),
        redirect: 'manual',
        signal: AbortSignal.any([AbortSignal.timeout(config.proxyTimeoutMs), disconnectController.signal]),
      });

      if (upstreamResponse.status >= 300 && upstreamResponse.status < 400) {
        await upstreamResponse.body?.cancel();
        circuitBreaker.recordFailure(breakerAttempt.isHalfOpenProbe);
        log.warn('Rejected redirect response from Dynatrace RUM beacon endpoint', {
          [ATTR_ERROR_TYPE]: 'rum_beacon_upstream_redirect',
          [ATTR_HTTP_RESPONSE_STATUS_CODE]: 502,
        });
        sendNoStoreStatus(response, 502);
        return;
      }

      // Only 200 OK Dynatrace protocol responses (`OK(...)` or `FL(...)`) are valid; never echo raw 4xx/5xx upstream bodies.
      if (upstreamResponse.status !== 200) {
        await upstreamResponse.body?.cancel();
        const isInfraFailure = upstreamResponse.status >= 500 || upstreamResponse.status === 401 || upstreamResponse.status === 403 || upstreamResponse.status === 407;
        const opened = isInfraFailure ? circuitBreaker.recordFailure(breakerAttempt.isHalfOpenProbe) : false;

        if (!isInfraFailure && breakerAttempt.isHalfOpenProbe) {
          circuitBreaker.cancelHalfOpenProbe();
        }

        log.warn(opened ? 'Dynatrace RUM beacon circuit breaker opened' : 'Dynatrace RUM beacon upstream returned unexpected status', {
          [ATTR_ERROR_TYPE]: opened ? 'rum_beacon_circuit_open' : 'rum_beacon_upstream_error',
          [ATTR_HTTP_RESPONSE_STATUS_CODE]: upstreamResponse.status,
        });
        sendNoStoreStatus(response, 502);
        return;
      }

      const responseBody = await readBoundedResponseText(upstreamResponse, MAX_BEACON_RESPONSE_BYTES);

      if (responseBody.startsWith('OK(')) {
        circuitBreaker.recordSuccess(breakerAttempt.isHalfOpenProbe);

        if (response.headersSent || response.writableEnded) {
          return;
        }

        // Strip all upstream headers (including Set-Cookie / Access-Control-*), keep `localStorage` config aligned to `/metrics/*`.
        const relayedBody = rewriteDynatraceBeaconResponseForProxy(responseBody);
        response.setHeader('Content-Type', 'text/plain; charset=utf-8');
        response.setHeader('Cache-Control', 'no-store');
        response.status(200).send(relayedBody);
        return;
      }

      if (responseBody.startsWith('FL(')) {
        circuitBreaker.recordSuccess(breakerAttempt.isHalfOpenProbe);
        log.warn('Dynatrace RUM beacon rejected by upstream forwarder', {
          [ATTR_ERROR_TYPE]: 'rum_beacon_rejected',
          [ATTR_HTTP_RESPONSE_STATUS_CODE]: 200,
        });

        if (response.headersSent || response.writableEnded) {
          return;
        }

        // Return a fixed static rejection marker without leaking raw upstream diagnostic text.
        response.setHeader('Content-Type', 'text/plain; charset=utf-8');
        response.setHeader('Cache-Control', 'no-store');
        response.status(200).send('FL(BF)');
        return;
      }

      // Unexpected 200 payload (e.g., an intermediate proxy HTML page): fail closed without echoing content.
      const opened = circuitBreaker.recordFailure(breakerAttempt.isHalfOpenProbe);
      log.warn(opened ? 'Dynatrace RUM beacon circuit breaker opened' : 'Dynatrace RUM beacon upstream returned unrecognized body', {
        [ATTR_ERROR_TYPE]: opened ? 'rum_beacon_circuit_open' : 'rum_beacon_upstream_invalid_body',
        [ATTR_HTTP_RESPONSE_STATUS_CODE]: 502,
      });

      if (!response.headersSent && !response.writableEnded) {
        sendNoStoreStatus(response, 502);
      }
    } catch (error) {
      if (disconnectController.signal.aborted) {
        if (breakerAttempt.isHalfOpenProbe) {
          circuitBreaker.cancelHalfOpenProbe();
        }

        return;
      }

      const opened = circuitBreaker.recordFailure(breakerAttempt.isHalfOpenProbe);
      log.warn(opened ? 'Dynatrace RUM beacon circuit breaker opened' : 'Dynatrace RUM beacon forwarding failed', {
        [ATTR_ERROR_TYPE]: error instanceof UpstreamResponseTooLargeError ? 'rum_beacon_upstream_response_too_large' : opened ? 'rum_beacon_circuit_open' : 'rum_beacon_forward_failed',
        [ATTR_HTTP_RESPONSE_STATUS_CODE]: 502,
      });

      if (!response.headersSent && !response.writableEnded) {
        sendNoStoreStatus(response, 502);
      }
    } finally {
      response.off('close', onResponseClose);
      inFlightBeacons -= 1;
    }
  };

  const dynatraceRumRouter = express.Router();
  dynatraceRumRouter.use(createRumSecurityHeadersMiddleware());
  dynatraceRumRouter.all('/lib.js', rumAgentScriptHandler);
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
