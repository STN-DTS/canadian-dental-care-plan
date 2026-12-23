/**
 * HTTP request validation guards for the isolated Dynatrace RUM reverse proxy routes:
 * - Same-origin enforcement derived strictly from `Host` + `request.protocol` (ignoring `X-Forwarded-Host`).
 * - Exact raw-path, method, query string, and content-type validation for `/metrics/lib.js` and `/metrics/rb_<environmentId>`.
 */
import type { Request } from 'express';

import { hasControlCharacters } from '~/.server/express-server/dynatrace-rum/privacy';
import { DYNATRACE_RUM_SCRIPT_PUBLIC_PATH, buildDynatraceBeaconPublicPath, isValidBeaconQueryForApplication } from '~/.server/express-server/dynatrace-rum/protocol';

/** Maximum raw UTF-8 byte length permitted for `/metrics/rb_<environmentId>` beacon query strings (including `?`). */
export const MAX_BEACON_QUERY_BYTES = 4096;

const AGENT_SCRIPT_RAW_PATH = DYNATRACE_RUM_SCRIPT_PUBLIC_PATH;
const AGENT_SCRIPT_VERSION_QUERY_REGEX = /^\?v=[A-Za-z0-9._-]{1,128}$/;

/**
 * Discriminated rejection result returned by RUM request validation guards.
 */
export type RequestRejection = Readonly<{
  ok: false;
  /** HTTP status code to send to the caller (e.g. `400`, `403`, `405`, `415`). */
  status: number;
  /** Optional `Allow` header value required for `405 Method Not Allowed` responses. */
  allow?: string;
  /** Optional structured OpenTelemetry `error.type` attribute for security-relevant rejections. */
  errorType?: string;
}>;

/**
 * Discriminated validation result for `GET|HEAD /metrics/lib.js` agent script requests.
 */
export type AgentScriptRequestValidation = Readonly<{ ok: true }> | RequestRejection;

/**
 * Discriminated validation result for `POST|GET /metrics/rb_<environmentId>` beacon relay requests.
 */
export type BeaconRequestValidation = Readonly<{ ok: true; rawQuery: string }> | RequestRejection;

function extractRawQueryForExactPath(originalUrl: string, expectedRawPath: string): string | undefined {
  const queryStart = originalUrl.indexOf('?');
  const rawPath = queryStart === -1 ? originalUrl : originalUrl.slice(0, queryStart);

  if (rawPath !== expectedRawPath) {
    return undefined;
  }

  return queryStart === -1 ? '' : originalUrl.slice(queryStart);
}

function isTextPlainContentType(contentType: string | undefined): boolean {
  if (!contentType) {
    return false;
  }

  const mediaType = contentType.split(';', 1)[0]?.trim().toLowerCase();
  return mediaType === 'text/plain';
}

/**
 * Derives the canonical expected origin from the Ingress-routed `Host` header (ignoring
 * potentially spoofed leftmost `X-Forwarded-Host` values) and normalizes default ports
 * (e.g., `:443` added by Azure Application Gateway) and hostname casing via `URL.parse`.
 *
 * @param request - Incoming Express request.
 * @returns Canonical `scheme://host[:non-default-port]` origin, or `undefined` if invalid.
 */
export function getExpectedOrigin(request: Request): string | undefined {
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
 * Validates that an incoming `/metrics/rb_<environmentId>` beacon request originates from the same origin,
 * preventing third-party websites from draining ESDC's Dynatrace DEM license units.
 *
 * @param request - Incoming Express request.
 * @returns `true` when origin headers satisfy strict same-origin checks.
 */
export function isSameOriginBeaconRequest(request: Request): boolean {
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

/**
 * Validates method, exact raw path (`/metrics/lib.js`), and optional `?v=<revision>` cache-buster
 * query string for incoming RUM agent script requests.
 *
 * @param request - Incoming Express request.
 * @returns `{ ok: true }` when valid, or a {@link RequestRejection} with HTTP status and optional `Allow` header.
 */
export function validateAgentScriptRequest(request: Request): AgentScriptRequestValidation {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return { ok: false, status: 405, allow: 'GET, HEAD' };
  }

  const rawQuery = extractRawQueryForExactPath(request.originalUrl, AGENT_SCRIPT_RAW_PATH);

  // Allow either a bare `/metrics/lib.js` request or a single `?v=<BUILD_REVISION>` cache-buster
  // matching `/api/locales`; the server cache key stays fixed so `?v=` cannot fragment BentoCache.
  if (rawQuery === undefined || (rawQuery !== '' && !AGENT_SCRIPT_VERSION_QUERY_REGEX.test(rawQuery))) {
    return { ok: false, status: 400 };
  }

  return { ok: true };
}

/**
 * Validates method, same-origin headers, exact raw path (`/metrics/rb_<environmentId>`),
 * bounded query string, application/type parameters, and method-specific body headers for
 * incoming RUM beacon requests.
 *
 * @param request - Incoming Express request.
 * @param expectedEnvironmentId - Dynatrace Managed environment UUID.
 * @param expectedApplicationId - Lowercase 12–16 hex Dynatrace Web Application ID.
 * @returns `{ ok: true, rawQuery }` when valid, or a {@link RequestRejection}.
 */
export function validateBeaconRequest(request: Request, expectedEnvironmentId: string, expectedApplicationId: string): BeaconRequestValidation {
  if (request.method !== 'GET' && request.method !== 'POST') {
    return { ok: false, status: 405, allow: 'GET, POST' };
  }

  if (!isSameOriginBeaconRequest(request)) {
    return { ok: false, status: 403, errorType: 'rum_beacon_origin_rejected' };
  }

  const rawQuery = extractRawQueryForExactPath(request.originalUrl, buildDynatraceBeaconPublicPath(expectedEnvironmentId));

  if (rawQuery === undefined || rawQuery.length <= 1 || Buffer.byteLength(rawQuery, 'utf8') > MAX_BEACON_QUERY_BYTES || hasControlCharacters(rawQuery) || !isValidBeaconQueryForApplication(rawQuery, expectedApplicationId)) {
    return { ok: false, status: 400 };
  }

  if (request.method === 'GET') {
    const contentLength = Number(request.get('content-length') ?? '0');

    if (contentLength > 0 || request.get('transfer-encoding') !== undefined) {
      return { ok: false, status: 400 };
    }
  } else if (!isTextPlainContentType(request.get('content-type'))) {
    return { ok: false, status: 415 };
  }

  return { ok: true, rawQuery };
}
