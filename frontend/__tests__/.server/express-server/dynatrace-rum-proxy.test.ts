import { Option } from 'effect';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Response as UndiciResponse } from 'undici';
import type { fetch as undiciFetch } from 'undici';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DYNATRACE_RUM_PROXY_MOUNT_PATH, createDynatraceRumProxy, maskClientIp, rewriteDynatraceBeaconResponseForProxy, rewriteDynatraceCompleteScriptForProxy, sanitizeRefererOriginPath } from '~/.server/express-server/dynatrace-rum-proxy';
import { DynatraceRumConfig } from '~/.server/web/configs/dynatrace-rum-config';
import { dynatraceRumConfigSchema } from '~/.server/web/configs/dynatrace-rum-config-schema';

import { createTestCacheFactory } from '../caching/fixtures/test-cache-factory';
import type { TestCacheFactory } from '../caching/fixtures/test-cache-factory';

const APP_ID = '4ea9adea09b9c11e';
const EMBEDDED_CONFIG = `app=${APP_ID}|srtbv=4|owasp=1|featureHash=ICA7NVfqrux|reportUrl=/rb_676a0299-9802-4933-99d4-481318a557db|rdnt=1|agentUri=/ruxitagentjs_ICA7NVfqrux_10351261123132658.js|auto=1`;

const VALID_COMPLETE_SCRIPT_BODY = `/* Dynatrace RUM */ (function(){var Va="${EMBEDDED_CONFIG}";var ta={cfg:"${EMBEDDED_CONFIG}"};` + `var dT_={};function f(da,g,Cd){da.agentUri=g;Cd.agentUri=Cd.agentUri||"";return "${'a'.repeat(12_000)}";}})();`;

function createEnabledRumConfig(overrides: Record<string, string | undefined> = {}): DynatraceRumConfig {
  const parsed = dynatraceRumConfigSchema.parse({
    DYNATRACE_RUM_ENABLED: 'true',
    DYNATRACE_RUM_SCRIPT_URI: `https://dynatrace.prod-dp.admin.dts-stn.com/jstag/managed/676a0299-9802-4933-99d4-481318a557db/${APP_ID}_complete.js`,
    ...overrides,
  });

  return new DynatraceRumConfig({ HTTP_PROXY_URL: undefined, ...parsed });
}

const baseConfig = createEnabledRumConfig();

async function withServer(app: express.Express, fn: (baseUrl: string) => Promise<void>): Promise<void> {
  const server: Server = await new Promise((resolve) => {
    const started = app.listen(0, '127.0.0.1', () => resolve(started));
  });

  try {
    const { port } = server.address() as AddressInfo;
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
}

describe('maskClientIp', () => {
  it('masks IPv4, port-suffixed IPv4, and IPv4-mapped IPv6 addresses to /24', () => {
    expect(maskClientIp('198.51.100.42')).toBe('198.51.100.0');
    expect(maskClientIp('198.51.100.42:54321')).toBe('198.51.100.0');
    expect(maskClientIp('::ffff:198.51.100.42')).toBe('198.51.100.0');
  });

  it('masks IPv6 and bracketed port-suffixed IPv6 addresses to /48', () => {
    expect(maskClientIp('2001:0db8:abcd:1234:5678::1')).toBe('2001:db8:abcd::');
    expect(maskClientIp('[2001:0db8:abcd:1234::1]:54321')).toBe('2001:db8:abcd::');
    expect(maskClientIp('::1')).toBe('::');
  });

  it('returns undefined for missing or invalid IP values', () => {
    expect(maskClientIp(undefined)).toBeUndefined();
    expect(maskClientIp('not-an-ip')).toBeUndefined();
  });
});

describe('sanitizeRefererOriginPath', () => {
  it('strips query strings and fragments from HTTP/HTTPS URLs', () => {
    expect(sanitizeRefererOriginPath('https://srv024.service.canada.ca/en/apply/personal-info?sin=123#step')).toBe('https://srv024.service.canada.ca/en/apply/personal-info');
    expect(sanitizeRefererOriginPath('javascript:alert(1)')).toBeUndefined();
  });
});

describe('rewriteDynatraceCompleteScriptForProxy & rewriteDynatraceBeaconResponseForProxy', () => {
  it('rewrites only embedded quoted config strings in _complete.js without touching JS code assignments', () => {
    const rewritten = rewriteDynatraceCompleteScriptForProxy(VALID_COMPLETE_SCRIPT_BODY);

    expect(rewritten).toBeDefined();
    expect(rewritten).not.toContain('reportUrl=/rb_');
    expect(rewritten).not.toContain('agentUri=/ruxitagentjs_');
    expect(rewritten!.match(/reportUrl=\/metrics\/collect/g)).toHaveLength(2);
    expect(rewritten!.match(/agentUri=\/metrics\/lib\.js/g)).toHaveLength(2);
    expect(rewritten!.match(/\|cors=1"/g)).toHaveLength(2);
    // JavaScript property assignments in code body must remain untouched.
    expect(rewritten).toContain('da.agentUri=g;Cd.agentUri=Cd.agentUri||""');
  });

  it('rewrites embedded config strings when keys like uam=1 precede app= (user action masking enabled)', () => {
    const maskedConfig = `uam=1|app=${APP_ID}|ssc=1|cssm=l|reportUrl=/rb_21a07aef-852b-4d9b-aa87-ee5f8b79f8c9|agentUri=/ruxitagentjs_ICANVfqru_10351261123132658.js|auto=1`;
    const script = `(function(){var Va="${maskedConfig}";var ta={cfg:"${maskedConfig}"};var dT_={};da.agentUri=g;})();`;
    const rewritten = rewriteDynatraceCompleteScriptForProxy(script);

    expect(rewritten).toBeDefined();
    expect(rewritten).not.toContain('reportUrl=/rb_');
    expect(rewritten).not.toContain('agentUri=/ruxitagentjs_');
    expect(rewritten!.match(/reportUrl=\/metrics\/collect/g)).toHaveLength(2);
    expect(rewritten!.match(/agentUri=\/metrics\/lib\.js/g)).toHaveLength(2);
    expect(rewritten!.match(/\|cors=1"/g)).toHaveLength(2);
    expect(rewritten).toContain('da.agentUri=g;');
  });

  it('returns undefined when script body does not contain an embedded Dynatrace config literal', () => {
    expect(rewriteDynatraceCompleteScriptForProxy('var dT_ = {};')).toBeUndefined();
  });

  it('rewrites reportUrl, agentUri, and cors=0 inside OK(...) beacon responses only', () => {
    expect(rewriteDynatraceBeaconResponseForProxy('OK(BF)|config=app=123|reportUrl=/rb_abc|agentUri=/ruxitagentjs_X_1.js|cors=0|dpvc=1')).toBe('OK(BF)|config=app=123|reportUrl=/metrics/collect|agentUri=/metrics/lib.js|cors=1|dpvc=1');
    expect(rewriteDynatraceBeaconResponseForProxy('FL(BF)|Error=Request invalid')).toBe('FL(BF)|Error=Request invalid');
  });
});

describe('createDynatraceRumProxy', () => {
  let cacheFactory: TestCacheFactory;

  beforeEach(() => {
    cacheFactory = createTestCacheFactory();
  });

  afterEach(async () => {
    await cacheFactory.close();
    vi.restoreAllMocks();
  });

  it('returns Option.none() when DynatraceRumConfig is disabled', () => {
    const disabledConfig = new DynatraceRumConfig({ HTTP_PROXY_URL: undefined, ...dynatraceRumConfigSchema.parse({}) });
    expect(Option.isNone(createDynatraceRumProxy(disabledConfig, { cacheFactory }))).toBe(true);
  });

  it('fetches _complete.js without an API token, rewrites embedded config, caches /metrics/lib.js, supports 304/HEAD, and strips Set-Cookie', async () => {
    const mockFetch = vi.fn<typeof undiciFetch>().mockResolvedValueOnce(
      new UndiciResponse(VALID_COMPLETE_SCRIPT_BODY, {
        status: 200,
        headers: {
          'content-type': 'text/javascript; charset=utf-8',
          'set-cookie': 'apmroute=2d522d5552772d4dc868b0dda285aefa; httponly; secure; path=/',
        },
      }),
    );

    const proxyOption = createDynatraceRumProxy(baseConfig, { cacheFactory, fetchFn: mockFetch, disableRateLimit: true });
    expect(Option.isSome(proxyOption)).toBe(true);
    const proxy = Option.getOrThrow(proxyOption);

    const app = express();
    app.set('trust proxy', true);
    app.use(DYNATRACE_RUM_PROXY_MOUNT_PATH, proxy.router);

    await withServer(app, async (baseUrl) => {
      const first = await fetch(`${baseUrl}/metrics/lib.js`);
      expect(first.status).toBe(200);
      expect(first.headers.get('content-type')).toBe('application/javascript; charset=utf-8');
      expect(first.headers.get('cache-control')).toBe('public, max-age=3600');
      expect(first.headers.get('x-content-type-options')).toBe('nosniff');
      expect(first.headers.get('set-cookie')).toBeNull();

      const servedBody = await first.text();
      expect(servedBody).toContain('reportUrl=/metrics/collect');
      expect(servedBody).toContain('agentUri=/metrics/lib.js');
      expect(servedBody).toContain('|cors=1"');
      expect(servedBody).not.toContain('reportUrl=/rb_');
      expect(servedBody).toContain('da.agentUri=g;Cd.agentUri=Cd.agentUri||""');

      const etag = first.headers.get('etag');
      expect(etag).toBeTruthy();

      // Single unauthenticated fetch to Managed /jstag/managed/<envId>/<appId>_complete.js.
      expect(mockFetch).toHaveBeenCalledOnce();
      const [upstreamUrl, init] = mockFetch.mock.calls[0]!;
      expect(String(upstreamUrl)).toBe(`https://dynatrace.prod-dp.admin.dts-stn.com/jstag/managed/676a0299-9802-4933-99d4-481318a557db/${APP_ID}_complete.js`);
      expect(init?.headers).toBeUndefined();

      // Second request with a `?v=<revision>` cache-buster hits the same BentoCache entry without calling upstream again.
      const cachedWithVersion = await fetch(`${baseUrl}/metrics/lib.js?v=d3a1cce4`);
      expect(cachedWithVersion.status).toBe(200);
      expect(cachedWithVersion.headers.get('etag')).toBe(etag);
      expect(mockFetch).toHaveBeenCalledOnce();

      // Conditional GET returns 304 Not Modified.
      const notModified = await fetch(`${baseUrl}/metrics/lib.js`, {
        headers: { 'if-none-match': etag! },
      });
      expect(notModified.status).toBe(304);

      // HEAD returns 200 with empty body.
      const head = await fetch(`${baseUrl}/metrics/lib.js`, { method: 'HEAD' });
      expect(head.status).toBe(200);
      expect(await head.text()).toBe('');
    });

    await proxy.close();
  });

  it('rejects unknown /metrics paths, query strings, HTML or unrewritable JS upstream responses, applies cold-start backoff, and rejects non-GET methods on /metrics/lib.js', async () => {
    const mockFetch = vi
      .fn<typeof undiciFetch>()
      .mockResolvedValueOnce(
        new UndiciResponse('<html><body>Login page</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        }),
      )
      .mockResolvedValueOnce(
        new UndiciResponse(`/* no config */ var dT_ = "${'x'.repeat(12_000)}";`, {
          status: 200,
          headers: { 'content-type': 'text/javascript; charset=utf-8' },
        }),
      );

    const proxy = Option.getOrThrow(createDynatraceRumProxy(baseConfig, { cacheFactory, fetchFn: mockFetch, disableRateLimit: true, agentFailureBackoffMs: 0 }));
    const app = express();
    const downstreamSpy = vi.fn((_req, res) => res.status(200).send('leaked'));
    app.use(DYNATRACE_RUM_PROXY_MOUNT_PATH, proxy.router);
    app.use(downstreamSpy);

    await withServer(app, async (baseUrl) => {
      // Unknown routes under /metrics return 404 and never leak downstream
      expect((await fetch(`${baseUrl}/metrics/ruxitagentjs_ICA7NVfqrux_10351261123132658.js`)).status).toBe(404);
      expect((await fetch(`${baseUrl}/metrics/evil.js`)).status).toBe(404);
      expect((await fetch(`${baseUrl}/metrics/nested/path`)).status).toBe(404);
      // Arbitrary or malformed query strings on /metrics/lib.js rejected (only `?v=<revision>` is allowed)
      expect((await fetch(`${baseUrl}/metrics/lib.js?foo=1`)).status).toBe(400);
      expect((await fetch(`${baseUrl}/metrics/lib.js?v=d3a1cce4&extra=1`)).status).toBe(400);
      expect((await fetch(`${baseUrl}/metrics/lib.js?v=../bad`)).status).toBe(400);
      // POST on /metrics/lib.js returns 405
      const postAgent = await fetch(`${baseUrl}/metrics/lib.js`, { method: 'POST' });
      expect(postAgent.status).toBe(405);
      expect(postAgent.headers.get('allow')).toBe('GET, HEAD');

      expect(mockFetch).not.toHaveBeenCalled();

      // Upstream HTML error page fails content validation -> 502 (never cached)
      const poisoned = await fetch(`${baseUrl}/metrics/lib.js`);
      expect(poisoned.status).toBe(502);
      expect(poisoned.headers.get('cache-control')).toBe('no-store');

      // Upstream JS missing embedded config literal fails rewrite validation -> 502 (never cached)
      const missingConfig = await fetch(`${baseUrl}/metrics/lib.js`);
      expect(missingConfig.status).toBe(502);
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(downstreamSpy).not.toHaveBeenCalled();
    });

    await proxy.close();

    // Verify cold-start backoff prevents repeated upstream calls during an outage.
    const backoffFetch = vi.fn<typeof undiciFetch>().mockRejectedValue(new Error('Upstream unreachable'));
    const backoffProxy = Option.getOrThrow(createDynatraceRumProxy(baseConfig, { cacheFactory, fetchFn: backoffFetch, disableRateLimit: true, agentFailureBackoffMs: 15_000 }));
    const backoffApp = express();
    backoffApp.use(DYNATRACE_RUM_PROXY_MOUNT_PATH, backoffProxy.router);

    await withServer(backoffApp, async (baseUrl) => {
      expect((await fetch(`${baseUrl}/metrics/lib.js`)).status).toBe(502);
      expect((await fetch(`${baseUrl}/metrics/lib.js`)).status).toBe(502);
      expect(backoffFetch).toHaveBeenCalledOnce();
    });

    await backoffProxy.close();
  });

  it('forwards same-origin /metrics/collect beacons with privacy filtering, IP masking, stripped headers, and rewritten OK(BF) config', async () => {
    const mockFetch = vi.fn<typeof undiciFetch>().mockResolvedValue(
      new UndiciResponse(`OK(BF)|config=app=${APP_ID}|reportUrl=/rb_676a0299|agentUri=/ruxitagentjs_ICA7NVfqrux_10351261123132658.js|cors=0`, {
        status: 200,
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          'set-cookie': 'apmroute=internal; path=/',
          'access-control-allow-origin': '*',
        },
      }),
    );

    const proxy = Option.getOrThrow(createDynatraceRumProxy(baseConfig, { cacheFactory, fetchFn: mockFetch, disableRateLimit: true }));
    const app = express();
    app.set('trust proxy', true);
    app.use(DYNATRACE_RUM_PROXY_MOUNT_PATH, proxy.router);

    await withServer(app, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/metrics/collect?type=js3&flavor=cors&app=${APP_ID}&dtAdk=abc`, {
        method: 'POST',
        headers: {
          'content-type': 'text/plain;charset=UTF-8',
          origin: baseUrl,
          'sec-fetch-site': 'same-origin',
          referer: `${baseUrl}/en/apply/personal-info?sin=999999999`,
          'x-dtreferer': `${baseUrl}/en/apply/step-1?secret=1`,
          'user-agent': 'Mozilla/5.0 CDCP-Test',
          dnt: '1',
          cookie: '__CDCP||session=secret-session; __CDCP||csrf=secret-csrf; _oauth2_proxy=secret-oauth',
          authorization: 'Bearer secret-token',
          'x-forwarded-for': '198.51.100.77',
          'x-forwarded-access-token': 'oauth-token',
          'x-forwarded-email': 'applicant@example.ca',
        },
        body: '3,1734620000000,1734620000100',
      });

      expect(response.status).toBe(200);
      expect(await response.text()).toBe(`OK(BF)|config=app=${APP_ID}|reportUrl=/metrics/collect|agentUri=/metrics/lib.js|cors=1`);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('set-cookie')).toBeNull();
      expect(response.headers.get('access-control-allow-origin')).toBeNull();

      expect(mockFetch).toHaveBeenCalledOnce();
      const [upstreamUrl, init] = mockFetch.mock.calls[0]!;
      expect(String(upstreamUrl)).toBe(`https://dynatrace.prod-dp.admin.dts-stn.com/bf/676a0299-9802-4933-99d4-481318a557db?type=js3&flavor=cors&app=${APP_ID}&dtAdk=abc`);
      expect(init?.redirect).toBe('manual');
      expect(Buffer.from(init?.body as Uint8Array).toString('utf8')).toBe('3,1734620000000,1734620000100');

      const forwardedHeaders = init?.headers as Record<string, string>;
      expect(forwardedHeaders['X-Forwarded-For']).toBe('198.51.100.0');
      expect(forwardedHeaders.Referer).toBe(`${baseUrl}/en/apply/personal-info`);
      expect(forwardedHeaders['x-dtreferer']).toBe(`${baseUrl}/en/apply/step-1`);
      expect(forwardedHeaders['User-Agent']).toBe('Mozilla/5.0 CDCP-Test');
      expect(forwardedHeaders.DNT).toBe('1');
      expect(forwardedHeaders.Cookie).toBeUndefined();
      expect(forwardedHeaders.cookie).toBeUndefined();
      expect(forwardedHeaders.Authorization).toBeUndefined();
      expect(forwardedHeaders.Origin).toBeUndefined();
      expect(forwardedHeaders['x-forwarded-access-token']).toBeUndefined();
      expect(forwardedHeaders['x-forwarded-email']).toBeUndefined();
    });

    await proxy.close();
  });

  it('enforces same-origin (ignoring spoofed X-Forwarded-Host), app ID, type, Content-Type, body size, GET/POST guards, and rate limiting on /metrics/collect', async () => {
    const mockFetch = vi.fn<typeof undiciFetch>().mockImplementation(async () => await Promise.resolve(new UndiciResponse('OK(BF)', { status: 200 })));

    const proxy = Option.getOrThrow(createDynatraceRumProxy(createEnabledRumConfig({ DYNATRACE_RUM_BEACON_MAX_BODY_BYTES: '64', DYNATRACE_RUM_BEACON_RATE_LIMIT_MAX_REQUESTS: '2' }), { cacheFactory, fetchFn: mockFetch }));
    const app = express();
    app.set('trust proxy', true);
    app.use(DYNATRACE_RUM_PROXY_MOUNT_PATH, proxy.router);

    await withServer(app, async (baseUrl) => {
      // Cross-origin POST -> 403 even with spoofed X-Forwarded-Host matching attacker origin
      const crossOrigin = await fetch(`${baseUrl}/metrics/collect?type=js3&app=${APP_ID}`, {
        method: 'POST',
        headers: { origin: 'https://evil.example', 'x-forwarded-host': 'evil.example', 'content-type': 'text/plain', 'x-forwarded-for': '198.51.100.1' },
        body: 'payload',
      });
      expect(crossOrigin.status).toBe(403);

      // GET without same-origin Sec-Fetch-Site or Referer -> 403
      const bareGet = await fetch(`${baseUrl}/metrics/collect?type=js3&app=${APP_ID}`, {
        method: 'GET',
        headers: { 'x-forwarded-for': '198.51.100.2' },
      });
      expect(bareGet.status).toBe(403);

      // Missing or mismatched `app` query parameter -> 400 (prevents cross-app beacon relay)
      const missingApp = await fetch(`${baseUrl}/metrics/collect?type=js3`, {
        method: 'POST',
        headers: { origin: baseUrl, 'content-type': 'text/plain', 'x-forwarded-for': '198.51.100.5' },
        body: 'payload',
      });
      expect(missingApp.status).toBe(400);

      const otherApp = await fetch(`${baseUrl}/metrics/collect?type=js3&app=aaaaaaaaaaaaaaaa`, {
        method: 'POST',
        headers: { origin: baseUrl, 'content-type': 'text/plain', 'x-forwarded-for': '198.51.100.6' },
        body: 'payload',
      });
      expect(otherApp.status).toBe(400);

      // Disallowed beacon `type` -> 400
      const invalidType = await fetch(`${baseUrl}/metrics/collect?type=m&app=${APP_ID}`, {
        method: 'POST',
        headers: { origin: baseUrl, 'content-type': 'text/plain', 'x-forwarded-for': '198.51.100.7' },
        body: 'payload',
      });
      expect(invalidType.status).toBe(400);

      // Wrong Content-Type -> 415
      const wrongType = await fetch(`${baseUrl}/metrics/collect?type=js3&app=${APP_ID}`, {
        method: 'POST',
        headers: { origin: baseUrl, 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.3' },
        body: '{}',
      });
      expect(wrongType.status).toBe(415);

      // Oversized payload -> 413
      const tooLarge = await fetch(`${baseUrl}/metrics/collect?type=js3&app=${APP_ID}`, {
        method: 'POST',
        headers: { origin: baseUrl, 'content-type': 'text/plain', 'x-forwarded-for': '198.51.100.4' },
        body: 'x'.repeat(128),
      });
      expect(tooLarge.status).toBe(413);

      // Valid GET with same-origin Sec-Fetch-Site -> 200
      const validGet = await fetch(`${baseUrl}/metrics/collect?type=js3&app=${APP_ID}&f=1`, {
        method: 'GET',
        headers: { 'sec-fetch-site': 'same-origin', 'x-forwarded-for': '198.51.100.22' },
      });
      expect(validGet.status).toBe(200);

      // Dedicated per-IP rate limit (limit=2) returns 429 on 3rd request from same IP
      const secondFromIp = await fetch(`${baseUrl}/metrics/collect?type=js3&app=${APP_ID}&f=2`, {
        method: 'GET',
        headers: { 'sec-fetch-site': 'same-origin', 'x-forwarded-for': '198.51.100.22' },
      });
      expect(secondFromIp.status).toBe(200);

      const thirdFromIp = await fetch(`${baseUrl}/metrics/collect?type=js3&app=${APP_ID}&f=3`, {
        method: 'GET',
        headers: { 'sec-fetch-site': 'same-origin', 'x-forwarded-for': '198.51.100.22' },
      });
      expect(thirdFromIp.status).toBe(429);
      expect(thirdFromIp.headers.get('cache-control')).toBe('no-store');
    });

    await proxy.close();
  });

  it('scrubs upstream 4xx and FL(BF) diagnostic bodies so internal details never leak downstream', async () => {
    const mockFetch = vi
      .fn<typeof undiciFetch>()
      .mockResolvedValueOnce(new UndiciResponse('FL(BF)|Error=Internal details on dynatrace.prod-dp.admin.dts-stn.com', { status: 200 }))
      .mockResolvedValueOnce(new UndiciResponse('Proxy Error from squid.internal:3128', { status: 403 }))
      .mockResolvedValueOnce(new UndiciResponse('<html>Unexpected SSO page</html>', { status: 200 }));

    const proxy = Option.getOrThrow(createDynatraceRumProxy(baseConfig, { cacheFactory, fetchFn: mockFetch, disableRateLimit: true }));
    const app = express();
    app.use(DYNATRACE_RUM_PROXY_MOUNT_PATH, proxy.router);

    await withServer(app, async (baseUrl) => {
      const headers = { origin: baseUrl, 'content-type': 'text/plain' };

      const flRes = await fetch(`${baseUrl}/metrics/collect?type=js3&app=${APP_ID}`, { method: 'POST', headers, body: 'b1' });
      expect(flRes.status).toBe(200);
      expect(await flRes.text()).toBe('FL(BF)');

      const forbiddenRes = await fetch(`${baseUrl}/metrics/collect?type=js3&app=${APP_ID}`, { method: 'POST', headers, body: 'b2' });
      expect(forbiddenRes.status).toBe(502);
      expect(await forbiddenRes.text()).toBe('');

      const htmlRes = await fetch(`${baseUrl}/metrics/collect?type=js3&app=${APP_ID}`, { method: 'POST', headers, body: 'b3' });
      expect(htmlRes.status).toBe(502);
      expect(await htmlRes.text()).toBe('');
    });

    await proxy.close();
  });

  it('opens the beacon circuit breaker after consecutive failures, rejects 3xx redirects, and does not close breaker on half-open client abort', async () => {
    let halfOpenProbeStarted = false;

    const mockFetch = vi
      .fn<typeof undiciFetch>()
      .mockResolvedValueOnce(new UndiciResponse('', { status: 302, headers: { location: 'http://169.254.169.254/' } }))
      .mockRejectedValueOnce(new Error('Upstream connection refused'))
      .mockImplementationOnce(
        async (_input, init) =>
          await new Promise((_resolve, reject) => {
            halfOpenProbeStarted = true;
            init?.signal?.addEventListener('abort', () => reject(new Error('Aborted')), { once: true });
          }),
      )
      .mockRejectedValueOnce(new Error('Still down'));

    const proxy = Option.getOrThrow(
      createDynatraceRumProxy(baseConfig, {
        cacheFactory,
        fetchFn: mockFetch,
        disableRateLimit: true,
        circuitBreakerFailureThreshold: 2,
        circuitBreakerOpenMs: 50,
      }),
    );
    const app = express();
    app.use(DYNATRACE_RUM_PROXY_MOUNT_PATH, proxy.router);

    await withServer(app, async (baseUrl) => {
      const headers = { origin: baseUrl, 'content-type': 'text/plain' };

      // 1st failure: 302 redirect rejected -> 502
      expect((await fetch(`${baseUrl}/metrics/collect?type=js3&app=${APP_ID}`, { method: 'POST', headers, body: 'b1' })).status).toBe(502);
      // 2nd failure: transport error -> 502 and opens breaker
      expect((await fetch(`${baseUrl}/metrics/collect?type=js3&app=${APP_ID}`, { method: 'POST', headers, body: 'b2' })).status).toBe(502);
      // 3rd request while open: dropped immediately with 503 without calling upstream
      expect((await fetch(`${baseUrl}/metrics/collect?type=js3&app=${APP_ID}`, { method: 'POST', headers, body: 'b3' })).status).toBe(503);
      expect(mockFetch).toHaveBeenCalledTimes(2);

      // Wait for open window to elapse, start half-open probe, and abort from client side.
      await new Promise((resolve) => setTimeout(resolve, 65));
      const abortController = new AbortController();
      const abortedProbe = fetch(`${baseUrl}/metrics/collect?type=js3&app=${APP_ID}`, {
        method: 'POST',
        headers,
        body: 'probe',
        signal: abortController.signal,
      }).catch(() => null);

      await new Promise((resolve) => setTimeout(resolve, 25));
      abortController.abort();
      await abortedProbe;
      await new Promise((resolve) => setTimeout(resolve, 25));

      // Breaker must still be half-open (not reset to closed): a single failed probe re-opens it immediately.
      expect(halfOpenProbeStarted).toBe(true);
      expect((await fetch(`${baseUrl}/metrics/collect?type=js3&app=${APP_ID}`, { method: 'POST', headers, body: 'probe-2' })).status).toBe(502);
      expect((await fetch(`${baseUrl}/metrics/collect?type=js3&app=${APP_ID}`, { method: 'POST', headers, body: 'blocked-again' })).status).toBe(503);
      expect(mockFetch).toHaveBeenCalledTimes(4);
    });

    await proxy.close();
  });
});
