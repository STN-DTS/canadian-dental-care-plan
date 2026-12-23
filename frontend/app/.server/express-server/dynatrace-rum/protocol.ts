/**
 * Pure Dynatrace Classic (Managed) RUM protocol helpers for the same-origin reverse proxy.
 *
 * Encapsulates public route path constants, agent script validation, beacon query validation,
 * and upstream beacon response classification with zero Express, HTTP client, or logging
 * dependencies.
 */

/** Mount prefix for the isolated same-origin RUM proxy router. */
export const DYNATRACE_RUM_PROXY_MOUNT_PATH = '/metrics';

/** Public same-origin URL path serving the Dynatrace `_complete.js` monitoring bundle. */
export const DYNATRACE_RUM_SCRIPT_PUBLIC_PATH = `${DYNATRACE_RUM_PROXY_MOUNT_PATH}/lib.js`;

/**
 * Builds the exact public same-origin URL path for the Dynatrace RUM beacon collector
 * (`/metrics/rb_<environmentId>`), matching Dynatrace's `OneAgent` beacon endpoint setting
 * configured with URL `/metrics`.
 *
 * @param environmentId - Dynatrace Managed environment UUID.
 * @returns Exact public beacon pathname expected from the browser.
 */
export function buildDynatraceBeaconPublicPath(environmentId: string): string {
  return `${DYNATRACE_RUM_PROXY_MOUNT_PATH}/rb_${environmentId}`;
}

/** Minimum accepted UTF-8 byte length for an upstream Dynatrace `_complete.js` agent bundle (10 KiB). */
export const MIN_AGENT_SCRIPT_BYTES = 10 * 1024;

/** Maximum accepted UTF-8 byte length for an upstream Dynatrace `_complete.js` agent bundle (512 KiB). */
export const MAX_AGENT_SCRIPT_BYTES = 512 * 1024;

const JAVASCRIPT_CONTENT_TYPE_REGEX = /^(?:application|text)\/(?:x-)?javascript\b/i;
const DYNATRACE_AGENT_MARKER_REGEX = /\b(?:dT_|ruxit|dtConfig)\b/;
const ALLOWED_BEACON_TYPES = new Set(['js', 'js2', 'js3']);

/**
 * Classified result of an upstream Dynatrace `/bf/<envId>` beacon response.
 *
 * - `ok`: valid `200 OK(...)` protocol response forwarded verbatim.
 * - `rejected`: valid `200 FL(...)` protocol rejection normalized to a static `'FL(BF)'` marker.
 * - `redirect`: upstream returned a `3xx` redirect status (rejected by the proxy).
 * - `unexpected_status`: upstream returned any other non-200 status, annotated with whether it counts as an infrastructure failure.
 * - `invalid_body`: upstream returned `200` with a missing or unrecognized body (e.g., an intermediate proxy HTML page).
 */
export type BeaconUpstreamOutcome =
  | Readonly<{ kind: 'ok'; body: string }>
  | Readonly<{ kind: 'rejected'; body: 'FL(BF)' }>
  | Readonly<{ kind: 'redirect' }>
  | Readonly<{ kind: 'unexpected_status'; status: number; isInfraFailure: boolean }>
  | Readonly<{ kind: 'invalid_body' }>;

/**
 * Validates that an upstream `/jstag/` response is genuine Dynatrace RUM JavaScript
 * and not an HTML error/login page or oversized/truncated payload.
 *
 * @param body - Decoded UTF-8 response body from the upstream script endpoint.
 * @param contentType - Upstream `Content-Type` header value, or `null` if absent.
 * @param minBytes - Minimum accepted UTF-8 byte length (defaults to {@link MIN_AGENT_SCRIPT_BYTES}).
 * @returns `true` when content type, byte-length bounds, non-HTML prefix, and Dynatrace markers all pass.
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
 * Validates that the beacon query string targets strictly the configured Dynatrace web
 * application (`app`) and uses an allowed JavaScript RUM beacon `type` (when present).
 *
 * @param rawQuery - Raw `?key=value...` query string from the incoming beacon request.
 * @param expectedApplicationId - Lowercase 12–16 hex application ID from configuration.
 * @returns `true` when `app` appears once and matches `expectedApplicationId` and all `type` values are allowed.
 */
export function isValidBeaconQueryForApplication(rawQuery: string, expectedApplicationId: string): boolean {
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

/**
 * Classifies an upstream Dynatrace `/bf/<envId>` HTTP status and optional response body into
 * a typed {@link BeaconUpstreamOutcome} without leaking raw diagnostic bodies on errors or rejections.
 *
 * @param status - HTTP status code returned by the upstream beacon endpoint.
 * @param body - Decoded upstream response body (required to classify `200` protocol payloads).
 * @returns Classified outcome describing how the proxy should respond and update circuit-breaker state.
 */
export function classifyBeaconUpstreamResponse(status: number, body?: string): BeaconUpstreamOutcome {
  if (status >= 300 && status < 400) {
    return { kind: 'redirect' };
  }

  if (status !== 200) {
    const isInfraFailure = status >= 500 || status === 401 || status === 403 || status === 407;
    return { kind: 'unexpected_status', status, isInfraFailure };
  }

  if (body?.startsWith('OK(')) {
    return { kind: 'ok', body };
  }

  if (body?.startsWith('FL(')) {
    return { kind: 'rejected', body: 'FL(BF)' };
  }

  return { kind: 'invalid_body' };
}
