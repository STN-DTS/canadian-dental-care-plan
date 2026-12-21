import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RedisClient } from '~/.server/data/redis/redis-client';
import { createRateLimitMiddleware } from '~/.server/express-server/middleware';
import { RedisRateLimitStore } from '~/.server/express-server/rate-limit-store';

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

const baseConfig = {
  RATE_LIMIT_ENABLED: true,
  RATE_LIMIT_MAX_REQUESTS: 2,
  RATE_LIMIT_WINDOW_SECONDS: 60,
  SESSION_KEY_PREFIX: 'SESSION:',
  SESSION_STORAGE_TYPE: 'memory' as const,
};

describe('createRateLimitMiddleware', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns a stably named middleware function for OpenTelemetry spans', () => {
    const prodMiddleware = createRateLimitMiddleware(true, baseConfig);
    const devMiddleware = createRateLimitMiddleware(false, baseConfig);
    const disabledMiddleware = createRateLimitMiddleware(true, { ...baseConfig, RATE_LIMIT_ENABLED: false });

    expect(prodMiddleware.name).toBe('rateLimitMiddleware');
    expect(devMiddleware.name).toBe('rateLimitMiddleware');
    expect(disabledMiddleware.name).toBe('rateLimitMiddleware');
  });

  it('bypasses rate limiting in non-production environments and when disabled by config', async () => {
    const devApp = express();
    devApp.use(createRateLimitMiddleware(false, baseConfig));
    devApp.get('/test', (_req, res) => res.status(200).send('ok'));

    await withServer(devApp, async (baseUrl) => {
      for (let i = 0; i < 4; i += 1) {
        // oxlint-disable-next-line eslint/no-await-in-loop
        const response = await fetch(`${baseUrl}/test`);
        expect(response.status).toBe(200);
      }
    });

    const disabledApp = express();
    disabledApp.use(createRateLimitMiddleware(true, { ...baseConfig, RATE_LIMIT_ENABLED: false }));
    disabledApp.get('/test', (_req, res) => res.status(200).send('ok'));

    await withServer(disabledApp, async (baseUrl) => {
      for (let i = 0; i < 4; i += 1) {
        // oxlint-disable-next-line eslint/no-await-in-loop
        const response = await fetch(`${baseUrl}/test`);
        expect(response.status).toBe(200);
      }
    });
  });

  it('enforces limit in production with draft-8 headers and returns 429 no-store when exceeded', async () => {
    const app = express();
    app.set('trust proxy', true);
    app.use(createRateLimitMiddleware(true, baseConfig));
    app.get('/en/apply', (_req, res) => res.status(200).send('ok'));

    await withServer(app, async (baseUrl) => {
      const headers = { 'user-agent': 'cdcp-test-agent', 'x-forwarded-for': '198.51.100.10' };
      const first = await fetch(`${baseUrl}/en/apply`, { headers });
      const second = await fetch(`${baseUrl}/en/apply`, { headers });
      const third = await fetch(`${baseUrl}/en/apply`, { headers });

      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(third.status).toBe(429);
      expect(third.headers.get('cache-control')).toBe('no-store');
      expect(third.headers.get('ratelimit')).toBeTruthy();
      expect(await third.json()).toEqual({ error: 'Too many requests. Please try again later.' });
    });
  });

  it('keys established sessions by sessionID while falling back to IP hash for uninitialized sessions', async () => {
    const app = express();
    app.set('trust proxy', true);
    let ephemeralCounter = 0;

    app.use((req, _res, next) => {
      const sessionHeader = req.headers['x-test-session'];

      if (typeof sessionHeader === 'string') {
        req.sessionID = sessionHeader;
        req.session = { cookie: {}, idToken: { sub: sessionHeader } } as unknown as express.Request['session'];
      } else {
        // Simulate saveUninitialized: false where cookie-rejecting clients get a fresh sessionID per request.
        ephemeralCounter += 1;
        req.sessionID = `ephemeral-${ephemeralCounter}`;
        req.session = { cookie: {} } as unknown as express.Request['session'];
      }

      next();
    });
    app.use(createRateLimitMiddleware(true, baseConfig));
    app.get('/en/protected', (_req, res) => res.status(200).send('ok'));

    await withServer(app, async (baseUrl) => {
      const sharedNatHeaders = { 'user-agent': 'shared-browser', 'x-forwarded-for': '203.0.113.5' };

      // Session A exhausts its own budget without blocking Session B behind the same NAT IP.
      expect((await fetch(`${baseUrl}/en/protected`, { headers: { ...sharedNatHeaders, 'x-test-session': 'sess-a' } })).status).toBe(200);
      expect((await fetch(`${baseUrl}/en/protected`, { headers: { ...sharedNatHeaders, 'x-test-session': 'sess-a' } })).status).toBe(200);
      expect((await fetch(`${baseUrl}/en/protected`, { headers: { ...sharedNatHeaders, 'x-test-session': 'sess-a' } })).status).toBe(429);
      expect((await fetch(`${baseUrl}/en/protected`, { headers: { ...sharedNatHeaders, 'x-test-session': 'sess-b' } })).status).toBe(200);

      // Cookie-rejecting client gets fresh ephemeral sessionIDs and rotates User-Agent,
      // but is still rate-limited by hashed IP.
      expect((await fetch(`${baseUrl}/en/protected`, { headers: { 'user-agent': 'ua-1', 'x-forwarded-for': '203.0.113.5' } })).status).toBe(200);
      expect((await fetch(`${baseUrl}/en/protected`, { headers: { 'user-agent': 'ua-2', 'x-forwarded-for': '203.0.113.5' } })).status).toBe(200);
      expect((await fetch(`${baseUrl}/en/protected`, { headers: { 'user-agent': 'ua-3', 'x-forwarded-for': '203.0.113.5' } })).status).toBe(429);
    });
  });

  it('fails open without crashing when the Redis store rejects', async () => {
    vi.spyOn(RedisRateLimitStore.prototype, 'increment').mockRejectedValueOnce(new Error('redis down'));
    const app = express();
    app.set('trust proxy', true);
    app.use(createRateLimitMiddleware(true, { ...baseConfig, SESSION_STORAGE_TYPE: 'redis' }));
    app.get('/en/apply', (_req, res) => res.status(200).send('ok'));

    await withServer(app, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/en/apply`, { headers: { 'x-forwarded-for': '198.51.100.20' } });
      expect(response.status).toBe(200);
    });
  });

  it('skips rate limiting for health probes, JWKS, back-channel logout, manifest, static assets, and i18n locale bundles', async () => {
    const app = express();
    app.set('trust proxy', true);
    app.use(createRateLimitMiddleware(true, { ...baseConfig, RATE_LIMIT_MAX_REQUESTS: 1 }));
    app.all('/*splat', (_req, res) => res.status(200).send('ok'));

    const exemptPaths = ['/api/livez', '/api/readyz', '/api/health', '/api/buildinfo', '/api/locales/en/application', '/api/locales/fr/gcweb', '/.well-known/jwks.json', '/auth/backchannel-logout', '/__manifest', '/assets/app.js', '/favicon.ico'];

    await withServer(app, async (baseUrl) => {
      for (const path of exemptPaths) {
        // oxlint-disable-next-line eslint/no-await-in-loop
        expect((await fetch(`${baseUrl}${path}`)).status).toBe(200);
        // oxlint-disable-next-line eslint/no-await-in-loop
        expect((await fetch(`${baseUrl}${path}`)).status).toBe(200);
      }

      // Deeper invalid paths under /api/locales/ must still be rate-limited.
      expect((await fetch(`${baseUrl}/api/locales/en/a/b`)).status).toBe(200);
      expect((await fetch(`${baseUrl}/api/locales/en/a/b`)).status).toBe(429);
    });
  });
});

describe('RedisRateLimitStore', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('increments atomically via Lua, computes resetTime with Temporal, and supports decrement/resetKey', async () => {
    vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T12:00:00Z') });
    const mockRedis = {
      eval: vi.fn().mockResolvedValue([3, 45_000]),
      decr: vi.fn().mockResolvedValue(2),
      del: vi.fn().mockResolvedValue(1),
    };
    const store = new RedisRateLimitStore('SESSION:', vi.fn().mockResolvedValue(mockRedis as unknown as RedisClient));
    store.init({ windowMs: 60_000 } as Parameters<RedisRateLimitStore['init']>[0]);

    const result = await store.increment('anon:abc');

    expect(result.totalHits).toBe(3);
    expect(result.resetTime?.getTime()).toBe(Temporal.Instant.from('2026-07-01T12:00:45Z').epochMilliseconds);
    expect(mockRedis.eval).toHaveBeenCalledWith(expect.stringContaining('INCR'), {
      keys: ['SESSION:RATE_LIMIT:anon:abc'],
      arguments: ['60000'],
    });

    await store.decrement('anon:abc');
    expect(mockRedis.decr).toHaveBeenCalledExactlyOnceWith('SESSION:RATE_LIMIT:anon:abc');

    await store.resetKey('anon:abc');
    expect(mockRedis.del).toHaveBeenCalledExactlyOnceWith('SESSION:RATE_LIMIT:anon:abc');
  });
});
