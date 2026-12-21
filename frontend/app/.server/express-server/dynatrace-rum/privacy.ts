/**
 * Pure privacy, client-IP normalization/masking, referer sanitization, rate-limit key hashing,
 * and outbound header allowlisting helpers for the Dynatrace RUM reverse proxy.
 *
 * Kept intentionally free of Express types so every privacy invariant is directly unit-testable.
 */
import { ipKeyGenerator } from 'express-rate-limit';
import { createHash } from 'node:crypto';
import { isIPv4, isIPv6 } from 'node:net';

const IPV4_WITH_PORT_REGEX = /^(\d{1,3}(?:\.\d{1,3}){3}):\d{1,5}$/;
const BRACKETED_IPV6_WITH_PORT_REGEX = /^\[([^\]]+)\](?::\d{1,5})?$/;
const MAX_USER_AGENT_LENGTH = 512;

/**
 * Input metadata used by {@link buildOutboundBeaconHeaders} to build the privacy-allowlisted
 * outbound header set forwarded to the Dynatrace Managed beacon endpoint.
 */
export interface OutboundBeaconHeadersInput {
  /** HTTP request method (for example, `'POST'` or `'GET'`). */
  readonly method: string;
  /** Raw incoming `User-Agent` header value, if present. */
  readonly userAgent?: string;
  /** Raw incoming `Referer` header value, if present. */
  readonly referer?: string;
  /** Raw incoming `x-dtreferer` header value, if present. */
  readonly dtReferer?: string;
  /** Raw incoming `DNT` header value, if present. */
  readonly dnt?: string;
  /** Raw client IP string (such as Express `request.ip` or socket remote address), if present. */
  readonly clientIp?: string;
}

/**
 * Reports whether `value` contains any ASCII control character (`0x00`–`0x1f` or `0x7f`).
 *
 * Uses character-code inspection rather than a control-character regex to satisfy linting
 * rules and prevent header-injection or log-forging characters in forwarded metadata.
 *
 * @param value - String to inspect.
 * @returns `true` if at least one ASCII control character is present, otherwise `false`.
 */
export function hasControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);

    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }

  return false;
}

/**
 * Strips optional proxy `:port` suffixes (such as Azure Application Gateway `198.51.100.42:54321`
 * or `[2001:db8::1]:54321`) and unwraps IPv4-mapped IPv6 (`::ffff:a.b.c.d`) addresses.
 *
 * @param rawIp - Raw client IP string from Express or socket metadata.
 * @returns Normalized IPv4 or IPv6 literal, or `undefined` when missing or unparseable.
 */
export function normalizeClientIp(rawIp: string | undefined): string | undefined {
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
 * - IPv4 (including port-suffixed, IPv4-mapped `::ffff:a.b.c.d`, or IPv4-compat `::a.b.c.d`): zeroes the last octet (`/24`).
 * - IPv6 (including bracketed port-suffixed): retains the first 48 bits (`/48`) via {@link ipKeyGenerator}.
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
    return maskIpv4ToSlash24(normalized);
  }

  const masked = ipKeyGenerator(normalized, 48);

  if (isIPv4(masked)) {
    return maskIpv4ToSlash24(masked);
  }

  return masked.split('/', 1)[0];
}

function maskIpv4ToSlash24(ipv4: string): string {
  const octets = ipv4.split('.');
  return `${octets[0]}.${octets[1]}.${octets[2]}.0`;
}

/**
 * Strips query strings and fragments from a URL header (`Referer` / `x-dtreferer`),
 * keeping only `origin + pathname` for HTTP/HTTPS URLs.
 *
 * @param headerValue - Raw header string to sanitize.
 * @returns `origin + pathname` for valid HTTP/HTTPS URLs, or `undefined` otherwise.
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
 * Derives a non-reversible SHA-256 rate-limit key for a client IP address.
 *
 * Normalizes the raw IP, applies {@link ipKeyGenerator} (which groups IPv6 clients by subnet),
 * and hashes the result — or `'unknown'` when the IP is missing or invalid — with SHA-256 so raw
 * client IPs are never stored in rate-limit buckets.
 *
 * @param rawIp - Raw client IP string from Express or socket metadata.
 * @returns Lowercase 64-character hexadecimal SHA-256 digest.
 */
export function resolveIpRateLimitKey(rawIp: string | undefined): string {
  const normalizedIp = normalizeClientIp(rawIp);
  const keyInput = normalizedIp ? ipKeyGenerator(normalizedIp) : 'unknown';
  return createHash('sha256').update(keyInput).digest('hex');
}

/**
 * Builds the strict privacy-allowlisted outbound header map for Dynatrace RUM beacon requests.
 *
 * Never forwards cookies, `Authorization`, `Origin`, or identity-proxy headers:
 * - Sets `Content-Type: text/plain; charset=utf-8` on `POST` requests.
 * - Forwards trimmed `User-Agent` capped to 512 characters when free of control characters.
 * - Forwards `Referer` and `x-dtreferer` stripped to `origin + pathname`.
 * - Forwards `DNT` only when trimmed to `'1'` or `'0'`.
 * - Forwards `X-Forwarded-For` masked to `/24` (IPv4) or `/48` (IPv6).
 *
 * @param input - Extracted request metadata for header allowlisting.
 * @returns Outbound header record safe to forward to the upstream Dynatrace beacon endpoint.
 */
export function buildOutboundBeaconHeaders(input: OutboundBeaconHeadersInput): Record<string, string> {
  const outboundHeaders: Record<string, string> = {};

  if (input.method === 'POST') {
    outboundHeaders['Content-Type'] = 'text/plain; charset=utf-8';
  }

  const userAgent = input.userAgent?.trim();

  if (userAgent && !hasControlCharacters(userAgent)) {
    outboundHeaders['User-Agent'] = userAgent.slice(0, MAX_USER_AGENT_LENGTH);
  }

  const sanitizedReferer = sanitizeRefererOriginPath(input.referer);

  if (sanitizedReferer) {
    outboundHeaders.Referer = sanitizedReferer;
  }

  const sanitizedDtReferer = sanitizeRefererOriginPath(input.dtReferer);

  if (sanitizedDtReferer) {
    outboundHeaders['x-dtreferer'] = sanitizedDtReferer;
  }

  const dnt = input.dnt?.trim();

  if (dnt === '1' || dnt === '0') {
    outboundHeaders.DNT = dnt;
  }

  const maskedIp = maskClientIp(input.clientIp);

  if (maskedIp) {
    outboundHeaders['X-Forwarded-For'] = maskedIp;
  }

  return outboundHeaders;
}
