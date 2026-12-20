import { isIP } from 'node:net';

import { getEnv } from '~/.server/utils/env-utils';

/**
 * Strips optional port / bracket notation and IPv6 zone identifiers from a raw
 * forwarded IP token and returns the bare IP if valid, or `null` otherwise.
 */
function normalizeValidIp(raw: string): string | null {
  let candidate = raw.trim();

  if (!candidate) {
    return null;
  }

  // Bracketed IPv6 with optional port: [2001:db8::1]:443
  if (candidate.startsWith('[')) {
    const closingBracketIndex = candidate.indexOf(']');

    if (closingBracketIndex === -1) {
      return null;
    }

    candidate = candidate.slice(1, closingBracketIndex);
  } else {
    // IPv4 with optional port: 192.0.2.1:54321 (only a single colon)
    const firstColon = candidate.indexOf(':');

    if (firstColon !== -1 && candidate.indexOf(':', firstColon + 1) === -1) {
      candidate = candidate.slice(0, firstColon);
    }
  }

  // Strip IPv6 zone identifier if present: fe80::1%eth0
  const zoneIndex = candidate.indexOf('%');

  if (zoneIndex !== -1) {
    candidate = candidate.slice(0, zoneIndex);
  }

  return isIP(candidate) === 0 ? null : candidate;
}

/**
 * Attempts to retrieve a validated client IP address from the "X-Forwarded-For" header of the HTTP request.
 *
 * If the "X-Forwarded-For" header exists, the first element of the comma-separated header is extracted
 * and validated as an IPv4 or IPv6 address (stripping any optional port or IPv6 zone ID). Malformed or
 * untrusted non-IP strings return `null` so downstream services such as hCaptcha never receive invalid `remoteip` values.
 *
 * In a development environment, this function will return "127.0.0.1" (localhost IP).
 *
 * @param request the incoming HTTP request object.
 * @returns the validated IP address or null if the header is missing or invalid.
 */
export function getClientIpAddress(request: Pick<Request, 'headers'>): string | null {
  const { NODE_ENV } = getEnv();

  if (NODE_ENV === 'development') {
    return '127.0.0.1';
  }

  const firstForwardedEntry = request.headers.get('X-Forwarded-For')?.split(',', 1)[0];
  return firstForwardedEntry ? normalizeValidIp(firstForwardedEntry) : null;
}
