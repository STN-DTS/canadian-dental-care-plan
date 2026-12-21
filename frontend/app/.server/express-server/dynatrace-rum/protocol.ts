/**
 * Pure Dynatrace Classic (Managed) RUM protocol helpers for the same-origin reverse proxy.
 *
 * Encapsulates public route path constants, `_complete.js` and `OK(...)` config rewriting,
 * agent script validation, beacon query validation, and upstream beacon response classification
 * with zero Express, HTTP client, or logging dependencies.
 */

/** Mount prefix for the isolated same-origin RUM proxy router. */
export const DYNATRACE_RUM_PROXY_MOUNT_PATH = '/metrics';

/** Public same-origin URL path serving the rewritten Dynatrace `_complete.js` monitoring bundle. */
export const DYNATRACE_RUM_SCRIPT_PUBLIC_PATH = `${DYNATRACE_RUM_PROXY_MOUNT_PATH}/lib.js`;

/** Public same-origin URL path accepting Dynatrace RUM beacons and relaying them to `/bf/<envId>`. */
export const DYNATRACE_RUM_BEACON_PUBLIC_PATH = `${DYNATRACE_RUM_PROXY_MOUNT_PATH}/collect`;

/** Minimum accepted UTF-8 byte length for an upstream Dynatrace `_complete.js` agent bundle (10 KiB). */
export const MIN_AGENT_SCRIPT_BYTES = 10 * 1024;

/** Maximum accepted UTF-8 byte length for an upstream Dynatrace `_complete.js` agent bundle (512 KiB). */
export const MAX_AGENT_SCRIPT_BYTES = 512 * 1024;

const JAVASCRIPT_CONTENT_TYPE_REGEX = /^(?:application|text)\/(?:x-)?javascript\b/i;
const DYNATRACE_AGENT_MARKER_REGEX = /\b(?:dT_|ruxit|dtConfig)\b/;
const EMBEDDED_CONFIG_LITERAL_REGEX =
  /"(app=[0-9a-f]{12,16}\|(?:[^"\\\r\n]|\\.)*|(?:[^"\\\r\n]|\\.)*\|app=[0-9a-f]{12,16}(?:\|(?:[^"\\\r\n]|\\.)*)?)"|'(app=[0-9a-f]{12,16}\|(?:[^'\\\r\n]|\\.)*|(?:[^'\\\r\n]|\\.)*\|app=[0-9a-f]{12,16}(?:\|(?:[^'\\\r\n]|\\.)*)?)'/g;
const DYNATRACE_APP_TOKEN_REGEX = /^app=[0-9a-f]{12,16}$/;
const CONFIG_TOKEN_DELIMITER_REGEX = /([|&])/;
const TRAILING_EOL_REGEX = /\r?\n$/;
const DISABLED_TRACEPARENT_TOKEN_REGEX = /^tp=(\d+),(\d+),0(?=$|,)/;
const DEFAULT_TRACEPARENT_TOKEN = 'tp=500,50,1';
const ALLOWED_BEACON_TYPES = new Set(['js', 'js2', 'js3']);

/**
 * Classified result of an upstream Dynatrace `/bf/<envId>` beacon response.
 *
 * - `ok`: valid `200 OK(...)` protocol response with `reportUrl`, `agentUri`, `cors`, and `tp` rewritten for the proxy.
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

function appendConfigToken(parts: string[], delimiter: '|' | '&', token: string): void {
  if (parts.length >= 2 && parts.at(-1) === '' && (parts.at(-2) === '|' || parts.at(-2) === '&')) {
    parts[parts.length - 1] = token;
    return;
  }

  parts.push(delimiter, token);
}

/**
 * Rewrites `reportUrl`, `agentUri`, `cors`, and `tp` inside a Dynatrace configuration payload
 * (pipe-delimited `_complete.js` config literals or `OK(...)` beacon responses) so the browser
 * communicates only with the generic same-origin `/metrics/*` routes, sends cookie-less
 * `flavor=cors` beacons (`dtAdk`), and emits W3C `traceparent` headers alongside `X-Dtpc`.
 *
 * @param payload - Pipe- or ampersand-delimited Dynatrace configuration string or `OK(...)` beacon payload.
 * @param scriptPath - Public same-origin path for the RUM agent script.
 * @param beaconPath - Public same-origin path for the RUM beacon collector.
 * @returns Rewritten configuration payload with proxy URLs, `cors=1`, and W3C `tp=...,1` enabled.
 */
export function rewriteDynatraceConfigForProxy(payload: string, scriptPath = DYNATRACE_RUM_SCRIPT_PUBLIC_PATH, beaconPath = DYNATRACE_RUM_BEACON_PUBLIC_PATH): string {
  const eolMatch = TRAILING_EOL_REGEX.exec(payload);
  const eol = eolMatch ? eolMatch[0] : '';
  const body = eol ? payload.slice(0, -eol.length) : payload;
  const isBeaconResponse = body.startsWith('OK(');
  const delimiter: '|' | '&' = body.includes('|') || !body.includes('&') ? '|' : '&';

  let hasConfigPrefix = false;
  let hasReportUrl = false;
  let hasAgentUri = false;
  let hasCors = false;
  let hasTp = false;

  const rawParts = body.split(CONFIG_TOKEN_DELIMITER_REGEX);
  const rewrittenParts: string[] = [];

  for (let index = 0; index < rawParts.length; index += 1) {
    const part = rawParts[index]!;

    // Odd indices are captured `|` or `&` delimiters from `CONFIG_TOKEN_DELIMITER_REGEX`.
    if (index % 2 === 1) {
      rewrittenParts.push(part);
      continue;
    }

    const prefix = part.startsWith('config=') ? 'config=' : '';

    if (prefix) {
      hasConfigPrefix = true;
    }

    const entry = prefix ? part.slice(prefix.length) : part;

    if (entry.startsWith('reportUrl=')) {
      hasReportUrl = true;
      rewrittenParts.push(`${prefix}reportUrl=${beaconPath}`);
    } else if (entry.startsWith('agentUri=')) {
      hasAgentUri = true;
      rewrittenParts.push(`${prefix}agentUri=${scriptPath}`);
    } else if (entry === 'cors' || entry === 'cors=0' || entry === 'cors=1') {
      hasCors = true;
      rewrittenParts.push(`${prefix}cors=1`);
    } else if (entry.startsWith('tp=')) {
      hasTp = true;
      rewrittenParts.push(`${prefix}${entry.replace(DISABLED_TRACEPARENT_TOKEN_REGEX, 'tp=$1,$2,1')}`);
    } else {
      rewrittenParts.push(part);
    }
  }

  if (isBeaconResponse) {
    const hasConfigDirective = hasConfigPrefix || hasReportUrl || hasAgentUri || hasCors || hasTp;

    if (!hasConfigDirective) {
      return payload;
    }

    if (hasConfigPrefix && !hasCors) {
      appendConfigToken(rewrittenParts, delimiter, 'cors=1');
    }

    if (!hasTp) {
      appendConfigToken(rewrittenParts, delimiter, DEFAULT_TRACEPARENT_TOKEN);
    }

    return `${rewrittenParts.join('')}${eol}`;
  }

  if (!hasReportUrl) {
    appendConfigToken(rewrittenParts, delimiter, `reportUrl=${beaconPath}`);
  }

  if (!hasCors) {
    appendConfigToken(rewrittenParts, delimiter, 'cors=1');
  }

  if (!hasTp) {
    appendConfigToken(rewrittenParts, delimiter, DEFAULT_TRACEPARENT_TOKEN);
  }

  return `${rewrittenParts.join('')}${eol}`;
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
 * Rewrites only the quoted (`"` or `'`) pipe-delimited Dynatrace configuration string literals
 * embedded in a `_complete.js` bundle without modifying any surrounding JavaScript code (such as
 * `da.agentUri=g`). Handles any key ordering (including `uam=1|app=...` when user action masking
 * is enabled).
 *
 * @param scriptBody - Raw JavaScript source of the upstream `_complete.js` bundle.
 * @param scriptPath - Public same-origin path for the RUM agent script.
 * @param beaconPath - Public same-origin path for the RUM beacon collector.
 * @returns Rewritten script body, or `undefined` when no embedded Dynatrace config literal is found.
 */
export function rewriteDynatraceCompleteScriptForProxy(scriptBody: string, scriptPath = DYNATRACE_RUM_SCRIPT_PUBLIC_PATH, beaconPath = DYNATRACE_RUM_BEACON_PUBLIC_PATH): string | undefined {
  let matchCount = 0;

  const rewritten = scriptBody.replaceAll(EMBEDDED_CONFIG_LITERAL_REGEX, (fullMatch, doubleQuoted: string | undefined, singleQuoted: string | undefined) => {
    const innerValue = doubleQuoted ?? singleQuoted;

    if (innerValue === undefined || !isDynatraceConfigLiteral(innerValue)) {
      return fullMatch;
    }

    const quote = doubleQuoted !== undefined ? '"' : "'";
    matchCount += 1;
    return `${quote}${rewriteDynatraceConfigForProxy(innerValue, scriptPath, beaconPath)}${quote}`;
  });

  return matchCount > 0 ? rewritten : undefined;
}

/**
 * Rewrites `reportUrl`, `agentUri`, `cors`, and `tp` inside an upstream `OK(...)` beacon
 * response by delegating to {@link rewriteDynatraceConfigForProxy} so Dynatrace `localStorage`
 * config updates never revert the browser back to `/rb_*` or disable W3C `traceparent`.
 *
 * @param responseBody - Raw upstream beacon response text.
 * @param scriptPath - Public same-origin path for the RUM agent script.
 * @param beaconPath - Public same-origin path for the RUM beacon collector.
 * @returns Rewritten response body for `OK(...)` payloads, or the original string otherwise.
 */
export function rewriteDynatraceBeaconResponseForProxy(responseBody: string, scriptPath = DYNATRACE_RUM_SCRIPT_PUBLIC_PATH, beaconPath = DYNATRACE_RUM_BEACON_PUBLIC_PATH): string {
  if (!responseBody.startsWith('OK(')) {
    return responseBody;
  }

  return rewriteDynatraceConfigForProxy(responseBody, scriptPath, beaconPath);
}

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
 * @param scriptPath - Public same-origin path for the RUM agent script.
 * @param beaconPath - Public same-origin path for the RUM beacon collector.
 * @returns Classified outcome describing how the proxy should respond and update circuit-breaker state.
 */
export function classifyBeaconUpstreamResponse(status: number, body?: string, scriptPath = DYNATRACE_RUM_SCRIPT_PUBLIC_PATH, beaconPath = DYNATRACE_RUM_BEACON_PUBLIC_PATH): BeaconUpstreamOutcome {
  if (status >= 300 && status < 400) {
    return { kind: 'redirect' };
  }

  if (status !== 200) {
    const isInfraFailure = status >= 500 || status === 401 || status === 403 || status === 407;
    return { kind: 'unexpected_status', status, isInfraFailure };
  }

  if (body?.startsWith('OK(')) {
    return { kind: 'ok', body: rewriteDynatraceBeaconResponseForProxy(body, scriptPath, beaconPath) };
  }

  if (body?.startsWith('FL(')) {
    return { kind: 'rejected', body: 'FL(BF)' };
  }

  return { kind: 'invalid_body' };
}
