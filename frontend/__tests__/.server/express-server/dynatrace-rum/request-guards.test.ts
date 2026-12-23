import type { Request } from 'express';
import { describe, expect, it } from 'vitest';

import { MAX_BEACON_QUERY_BYTES, getExpectedOrigin, isSameOriginBeaconRequest, validateAgentScriptRequest, validateBeaconRequest } from '~/.server/express-server/dynatrace-rum/request-guards';

const ENV_ID = '676a0299-9802-4933-99d4-481318a557db';
const APP_ID = '4ea9adea09b9c11e';
const BEACON_PATH = `/metrics/rb_${ENV_ID}`;

function createMockRequest(options: { method?: string; protocol?: string; originalUrl?: string; headers?: Record<string, string> } = {}): Request {
  const normalizedHeaders = new Map(Object.entries(options.headers ?? {}).map(([key, value]) => [key.toLowerCase(), value]));

  return {
    method: options.method ?? 'GET',
    protocol: options.protocol ?? 'https',
    originalUrl: options.originalUrl ?? '/metrics/lib.js',
    get: (headerName: string) => normalizedHeaders.get(headerName.toLowerCase()),
  } as unknown as Request;
}

describe('getExpectedOrigin', () => {
  it('canonicalizes default :443 and :80 ports and normalizes uppercase hostnames', () => {
    const httpsRequest = createMockRequest({
      protocol: 'https',
      headers: { host: 'SRV024.Service.Canada.CA:443' },
    });
    const httpRequest = createMockRequest({
      protocol: 'http',
      headers: { host: 'LOCALHOST:80' },
    });

    expect(getExpectedOrigin(httpsRequest)).toBe('https://srv024.service.canada.ca');
    expect(getExpectedOrigin(httpRequest)).toBe('http://localhost');
  });

  it('preserves non-default ports', () => {
    const request = createMockRequest({
      protocol: 'https',
      headers: { host: 'srv024.service.canada.ca:8443' },
    });

    expect(getExpectedOrigin(request)).toBe('https://srv024.service.canada.ca:8443');
  });

  it('derives origin strictly from Host and ignores X-Forwarded-Host', () => {
    const request = createMockRequest({
      protocol: 'https',
      headers: {
        host: 'srv024.service.canada.ca',
        'x-forwarded-host': 'evil.example.com',
      },
    });

    expect(getExpectedOrigin(request)).toBe('https://srv024.service.canada.ca');
  });

  it('returns undefined when Host is missing, malformed, or protocol is non-HTTP(S)', () => {
    expect(getExpectedOrigin(createMockRequest({ headers: {} }))).toBeUndefined();
    expect(getExpectedOrigin(createMockRequest({ headers: { host: '   ' } }))).toBeUndefined();
    expect(getExpectedOrigin(createMockRequest({ headers: { host: 'bad host name' } }))).toBeUndefined();
    expect(getExpectedOrigin(createMockRequest({ protocol: 'ftp', headers: { host: 'example.com' } }))).toBeUndefined();
  });
});

describe('isSameOriginBeaconRequest', () => {
  it('accepts same-origin POST requests via Origin, Sec-Fetch-Site, or Referer (including :443 normalization)', () => {
    expect(
      isSameOriginBeaconRequest(
        createMockRequest({
          method: 'POST',
          protocol: 'https',
          headers: {
            host: 'SRV024.service.canada.ca:443',
            origin: 'https://srv024.service.canada.ca',
          },
        }),
      ),
    ).toBe(true);

    expect(
      isSameOriginBeaconRequest(
        createMockRequest({
          method: 'POST',
          protocol: 'https',
          headers: {
            host: 'srv024.service.canada.ca',
            'sec-fetch-site': 'SAME-ORIGIN',
          },
        }),
      ),
    ).toBe(true);

    expect(
      isSameOriginBeaconRequest(
        createMockRequest({
          method: 'POST',
          protocol: 'https',
          headers: {
            host: 'srv024.service.canada.ca',
            referer: 'https://srv024.service.canada.ca/en/apply',
          },
        }),
      ),
    ).toBe(true);
  });

  it('rejects cross-origin, malformed, or spoofed X-Forwarded-Host requests', () => {
    expect(
      isSameOriginBeaconRequest(
        createMockRequest({
          method: 'POST',
          headers: {
            host: 'srv024.service.canada.ca',
            'x-forwarded-host': 'evil.example.com',
            origin: 'https://evil.example.com',
          },
        }),
      ),
    ).toBe(false);

    expect(
      isSameOriginBeaconRequest(
        createMockRequest({
          method: 'POST',
          headers: {
            host: 'srv024.service.canada.ca',
            origin: 'https://srv024.service.canada.ca',
            'sec-fetch-site': 'cross-site',
          },
        }),
      ),
    ).toBe(false);

    expect(
      isSameOriginBeaconRequest(
        createMockRequest({
          method: 'POST',
          headers: {
            host: 'srv024.service.canada.ca',
            origin: 'null',
          },
        }),
      ),
    ).toBe(false);

    expect(
      isSameOriginBeaconRequest(
        createMockRequest({
          method: 'POST',
          headers: {
            host: 'srv024.service.canada.ca',
            origin: 'https://srv024.service.canada.ca',
            referer: 'https://evil.example.com/page',
          },
        }),
      ),
    ).toBe(false);

    expect(
      isSameOriginBeaconRequest(
        createMockRequest({
          method: 'POST',
          headers: { host: 'srv024.service.canada.ca' },
        }),
      ),
    ).toBe(false);

    expect(
      isSameOriginBeaconRequest(
        createMockRequest({
          method: 'POST',
          headers: { origin: 'https://srv024.service.canada.ca' },
        }),
      ),
    ).toBe(false);
  });

  it('requires Sec-Fetch-Site or Referer (not Origin alone) for GET beacon requests', () => {
    expect(
      isSameOriginBeaconRequest(
        createMockRequest({
          method: 'GET',
          headers: {
            host: 'srv024.service.canada.ca',
            'sec-fetch-site': 'same-origin',
          },
        }),
      ),
    ).toBe(true);

    expect(
      isSameOriginBeaconRequest(
        createMockRequest({
          method: 'GET',
          headers: {
            host: 'srv024.service.canada.ca',
            referer: 'https://srv024.service.canada.ca/en',
          },
        }),
      ),
    ).toBe(true);

    expect(
      isSameOriginBeaconRequest(
        createMockRequest({
          method: 'GET',
          headers: {
            host: 'srv024.service.canada.ca',
            origin: 'https://srv024.service.canada.ca',
          },
        }),
      ),
    ).toBe(false);
  });
});

describe('validateAgentScriptRequest', () => {
  it('accepts GET and HEAD on /metrics/lib.js with no query or valid ?v=<revision> up to 128 chars', () => {
    expect(validateAgentScriptRequest(createMockRequest({ method: 'GET', originalUrl: '/metrics/lib.js' }))).toEqual({ ok: true });
    expect(validateAgentScriptRequest(createMockRequest({ method: 'HEAD', originalUrl: '/metrics/lib.js?v=release_8.0.2-abc' }))).toEqual({ ok: true });
    expect(validateAgentScriptRequest(createMockRequest({ method: 'GET', originalUrl: `/metrics/lib.js?v=${'a'.repeat(128)}` }))).toEqual({ ok: true });
  });

  it('rejects methods other than GET and HEAD with 405 and Allow header', () => {
    expect(validateAgentScriptRequest(createMockRequest({ method: 'POST', originalUrl: '/metrics/lib.js' }))).toEqual({
      ok: false,
      status: 405,
      allow: 'GET, HEAD',
    });
    expect(validateAgentScriptRequest(createMockRequest({ method: 'DELETE', originalUrl: '/metrics/lib.js' }))).toEqual({
      ok: false,
      status: 405,
      allow: 'GET, HEAD',
    });
  });

  it('rejects unexpected raw paths and invalid query strings with 400', () => {
    const invalidUrls = ['/metrics/collect', '/metrics/lib.js/', '/metrics/../metrics/lib.js', '/metrics/lib.js?foo=bar', '/metrics/lib.js?v=', '/metrics/lib.js?v=abc&extra=1', '/metrics/lib.js?v=bad/char', `/metrics/lib.js?v=${'a'.repeat(129)}`];

    for (const originalUrl of invalidUrls) {
      expect(validateAgentScriptRequest(createMockRequest({ method: 'GET', originalUrl }))).toEqual({
        ok: false,
        status: 400,
      });
    }
  });
});

describe('validateBeaconRequest', () => {
  const validQuery = `?type=js3&app=${APP_ID}&flavor=cors`;
  const sameOriginHeaders = {
    host: 'srv024.service.canada.ca',
    origin: 'https://srv024.service.canada.ca',
    'sec-fetch-site': 'same-origin',
  };

  it('accepts valid same-origin POST beacons with text/plain Content-Type', () => {
    const request = createMockRequest({
      method: 'POST',
      originalUrl: `${BEACON_PATH}${validQuery}`,
      headers: {
        ...sameOriginHeaders,
        'content-type': 'text/plain; charset=utf-8',
      },
    });

    expect(validateBeaconRequest(request, ENV_ID, APP_ID)).toEqual({ ok: true, rawQuery: validQuery });
  });

  it('accepts valid same-origin GET beacons without a body', () => {
    const request = createMockRequest({
      method: 'GET',
      originalUrl: `${BEACON_PATH}${validQuery}`,
      headers: {
        host: 'srv024.service.canada.ca',
        'sec-fetch-site': 'same-origin',
        'content-length': '0',
      },
    });

    expect(validateBeaconRequest(request, ENV_ID, APP_ID)).toEqual({ ok: true, rawQuery: validQuery });
  });

  it('rejects unsupported HTTP methods with 405 and Allow header', () => {
    const request = createMockRequest({
      method: 'PUT',
      originalUrl: `${BEACON_PATH}${validQuery}`,
      headers: sameOriginHeaders,
    });

    expect(validateBeaconRequest(request, ENV_ID, APP_ID)).toEqual({
      ok: false,
      status: 405,
      allow: 'GET, POST',
    });
  });

  it('rejects cross-origin beacon requests with 403 and rum_beacon_origin_rejected', () => {
    const request = createMockRequest({
      method: 'POST',
      originalUrl: `${BEACON_PATH}${validQuery}`,
      headers: {
        host: 'srv024.service.canada.ca',
        origin: 'https://attacker.example.com',
        'content-type': 'text/plain',
      },
    });

    expect(validateBeaconRequest(request, ENV_ID, APP_ID)).toEqual({
      ok: false,
      status: 403,
      errorType: 'rum_beacon_origin_rejected',
    });
  });

  it('rejects invalid raw paths, missing/oversized/control-char queries, and invalid app/type with 400', () => {
    const queryPrefix = `?app=${APP_ID}&type=js3&pad=`;
    const exactLimitQuery = `${queryPrefix}${'x'.repeat(MAX_BEACON_QUERY_BYTES - queryPrefix.length)}`;
    const overLimitQuery = `${queryPrefix}${'x'.repeat(MAX_BEACON_QUERY_BYTES - queryPrefix.length + 1)}`;

    expect(
      validateBeaconRequest(
        createMockRequest({
          method: 'POST',
          originalUrl: `${BEACON_PATH}${exactLimitQuery}`,
          headers: { ...sameOriginHeaders, 'content-type': 'text/plain' },
        }),
        ENV_ID,
        APP_ID,
      ),
    ).toEqual({ ok: true, rawQuery: exactLimitQuery });

    const invalidUrls = [
      `/metrics/lib.js${validQuery}`,
      `/metrics/collect${validQuery}`,
      `/metrics/rb_00000000-0000-0000-0000-000000000000${validQuery}`,
      `${BEACON_PATH}/${validQuery}`,
      BEACON_PATH,
      `${BEACON_PATH}?`,
      `${BEACON_PATH}${overLimitQuery}`,
      `${BEACON_PATH}?app=${APP_ID}&type=js3&bad=\u000d\u000a`,
      `${BEACON_PATH}?app=0000000000000000&type=js3`,
      `${BEACON_PATH}?app=${APP_ID}&app=${APP_ID}&type=js3`,
      `${BEACON_PATH}?app=${APP_ID}&type=invalid`,
    ];

    for (const originalUrl of invalidUrls) {
      const request = createMockRequest({
        method: 'POST',
        originalUrl,
        headers: {
          ...sameOriginHeaders,
          'content-type': 'text/plain',
        },
      });

      expect(validateBeaconRequest(request, ENV_ID, APP_ID)).toEqual({ ok: false, status: 400 });
    }
  });

  it('rejects GET beacons with Content-Length > 0 or Transfer-Encoding header with 400', () => {
    const withContentLength = createMockRequest({
      method: 'GET',
      originalUrl: `${BEACON_PATH}${validQuery}`,
      headers: {
        host: 'srv024.service.canada.ca',
        'sec-fetch-site': 'same-origin',
        'content-length': '12',
      },
    });

    const withTransferEncoding = createMockRequest({
      method: 'GET',
      originalUrl: `${BEACON_PATH}${validQuery}`,
      headers: {
        host: 'srv024.service.canada.ca',
        'sec-fetch-site': 'same-origin',
        'transfer-encoding': 'chunked',
      },
    });

    expect(validateBeaconRequest(withContentLength, ENV_ID, APP_ID)).toEqual({ ok: false, status: 400 });
    expect(validateBeaconRequest(withTransferEncoding, ENV_ID, APP_ID)).toEqual({ ok: false, status: 400 });
  });

  it('rejects POST beacons without text/plain Content-Type with 415', () => {
    const missingContentType = createMockRequest({
      method: 'POST',
      originalUrl: `${BEACON_PATH}${validQuery}`,
      headers: sameOriginHeaders,
    });

    const jsonContentType = createMockRequest({
      method: 'POST',
      originalUrl: `${BEACON_PATH}${validQuery}`,
      headers: {
        ...sameOriginHeaders,
        'content-type': 'application/json',
      },
    });

    expect(validateBeaconRequest(missingContentType, ENV_ID, APP_ID)).toEqual({ ok: false, status: 415 });
    expect(validateBeaconRequest(jsonContentType, ENV_ID, APP_ID)).toEqual({ ok: false, status: 415 });
  });
});
