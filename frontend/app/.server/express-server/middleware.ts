import { ATTR_ERROR_TYPE, ATTR_HTTP_REQUEST_METHOD, ATTR_HTTP_RESPONSE_STATUS_CODE, ATTR_OTEL_EVENT_NAME, ATTR_URL_PATH } from '@opentelemetry/semantic-conventions';
import { Redacted } from 'effect';
import type { Request, RequestHandler } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import expressSession from 'express-session';
import { minimatch } from 'minimatch';
import morgan from 'morgan';
import { createHash, randomUUID } from 'node:crypto';

import type { ServerConfig } from '~/.server/configs';
import { RedisRateLimitStore } from '~/.server/express-server/rate-limit-store';
import { createMemoryStore, createRedisStore } from '~/.server/express-server/session';
import { createLogger } from '~/.server/logging';
import { ATTR_CDCP_HTTP_RESPONSE_CONTENT_LENGTH_BYTES, ATTR_CDCP_HTTP_RESPONSE_TIME_MS } from '~/.server/logging/log-attributes';
import { setSingleton } from '~/.server/utils/instance-registry';

/**
 * Checks if a given path should be ignored based on a list of ignore patterns.
 *
 * @param ignorePatterns - An array of glob patterns to match against the path.
 * @param path - The path to check.
 * @returns - True if the path should be ignored, false otherwise.
 */
function shouldIgnore(ignorePatterns: string[], path: string): boolean {
  return ignorePatterns.some((entry) => minimatch(path, entry, { dot: true }));
}

/**
 * Creates named middleware that increases the maximum number of listeners for the response object.
 *
 * This is useful when multiple middleware (compression, morgan, express-session, etc.) each attach
 * internal 'finish' listeners to the response via on-finished, and our custom routeRequestCounter adds one more.
 * Combined, these exceed Node's default limit of 10, triggering a MaxListenersExceededWarning.
 * Raising to 15 accommodates all current listeners with headroom.
 */
export function createResponseMaxListenersMiddleware(maxListeners = 15): RequestHandler {
  return function responseMaxListenersMiddleware(_req, res, next) {
    res.setMaxListeners(maxListeners);
    next();
  };
}

/**
 * Creates named middleware that applies security response headers.
 *
 * Returned middleware can be registered directly with `app.use(...)`.
 *
 * @see: https://cheatsheetseries.owasp.org/cheatsheets/HTTP_Headers_Cheat_Sheet.html
 */
export function createSecurityHeadersMiddleware(): RequestHandler {
  const log = createLogger('express/middleware/securityHeadersMiddleware');
  const ignorePatterns: string[] = [];

  // oxfmt-ignore
  const permissionsPolicy = [
    'camera=()',
    'display-capture=()',
    'fullscreen=()',
    'geolocation=()',
    'interest-cohort=()',
    'microphone=()',
    'publickey-credentials-get=()',
    'screen-wake-lock=()',
  ].join(', ');

  return function securityHeadersMiddleware(request, response, next) {
    if (shouldIgnore(ignorePatterns, request.path)) {
      log.trace('Skipping security response headers', { [ATTR_URL_PATH]: request.path });
      return next();
    }

    log.debug('Adding security headers to response');

    response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    response.setHeader('Permissions-Policy', permissionsPolicy);
    response.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    response.setHeader('Server', 'webserver');
    response.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Frame-Options', 'deny');

    next();
  };
}

/**
 * Creates named request-logger middleware with structured completion records and status-based severity.
 * Final 1xx-4xx and incomplete responses log at Winston `http`, 5xx at ERROR.
 *
 * The cdcp.http.request.completed event contains method, the application request path, status when sent,
 * response time in milliseconds and declared response content length in bytes when available.
 * Incomplete responses carry a fixed error type; they usually mean the client disconnected. Health readiness requests are excluded.
 */
export function createRequestLoggerMiddleware(_isProduction: boolean): RequestHandler {
  const log = createLogger('express/middleware/requestLoggerMiddleware');

  // List of paths to ignore for request logging. These are typically health check endpoints that
  // are called frequently and can clutter the logs.
  const ignorePatterns: string[] = ['/api/readyz'];

  return function requestLoggerMiddleware(request, response, next) {
    if (shouldIgnore(ignorePatterns, request.path)) {
      return next();
    }

    const pathname = request.path;
    const method = request.method;

    return morgan((tokens, req, res) => {
      const status = res.headersSent ? res.statusCode : undefined;
      const responseTime = tokens['response-time']?.(req, res);
      const contentLength = res.getHeader('content-length');
      const incomplete = !res.writableFinished;
      const attributes = {
        [ATTR_OTEL_EVENT_NAME]: 'cdcp.http.request.completed',
        [ATTR_HTTP_REQUEST_METHOD]: method,
        [ATTR_URL_PATH]: pathname,
        ...(status !== undefined && { [ATTR_HTTP_RESPONSE_STATUS_CODE]: status }),
        ...(responseTime !== undefined && { [ATTR_CDCP_HTTP_RESPONSE_TIME_MS]: Number(responseTime) }),
        ...(contentLength !== undefined && Number.isFinite(Number(contentLength)) && { [ATTR_CDCP_HTTP_RESPONSE_CONTENT_LENGTH_BYTES]: Number(contentLength) }),
        ...(incomplete ? { [ATTR_ERROR_TYPE]: 'http_response_incomplete' } : res.statusCode >= 400 ? { [ATTR_ERROR_TYPE]: String(res.statusCode) } : {}),
      };

      // Incomplete responses are usually client disconnects (navigation, cancelled asset downloads).
      // Server-side stream and handler failures are logged at ERROR by the layer that handles them.
      if (incomplete) {
        log.http('HTTP response incomplete', attributes);
      } else if (res.statusCode >= 500) {
        log.error('HTTP request completed', attributes);
      } else {
        // Inbound 4xx are expected client outcomes (form validation, not found) and share the success level.
        log.http('HTTP request completed', attributes);
      }
    })(request, response, next);
  };
}

/**
 * Creates named session middleware, optionally skipping it for bots and specific paths.
 *
 * Session store is selected from server configuration. Excluded paths bypass session setup.
 */
export async function createSessionMiddleware(isProduction: boolean, serverConfig: ServerConfig): Promise<RequestHandler> {
  const log = createLogger('express/middleware/sessionMiddleware');

  const ignorePatterns = [
    '/api/buildinfo', //
    '/api/health',
    '/api/locales/*/*',
    '/api/readyz',
    '/auth/backchannel-logout',
    '/.well-known/jwks.json',
    '/oidc/**',
  ];

  const { SESSION_STORAGE_TYPE, SESSION_COOKIE_DOMAIN, SESSION_COOKIE_NAME, SESSION_COOKIE_PATH, SESSION_COOKIE_SAME_SITE, SESSION_COOKIE_SECRET, SESSION_COOKIE_SECURE } = serverConfig;

  const sessionStore =
    SESSION_STORAGE_TYPE === 'redis' //
      ? await createRedisStore(serverConfig)
      : createMemoryStore();

  setSingleton('expressSessionStore', sessionStore);

  const generatedSessionMiddleware = expressSession({
    store: sessionStore,
    name: SESSION_COOKIE_NAME,
    secret: Redacted.value(SESSION_COOKIE_SECRET),
    genid: () => randomUUID(),
    proxy: true,
    resave: false,
    rolling: true,
    saveUninitialized: false,
    cookie: {
      domain: SESSION_COOKIE_DOMAIN,
      path: SESSION_COOKIE_PATH,
      secure: SESSION_COOKIE_SECURE ? isProduction : false,
      httpOnly: true,
      sameSite: SESSION_COOKIE_SAME_SITE,
    },
  });

  return async function sessionMiddleware(request, response, next) {
    if (shouldIgnore(ignorePatterns, request.path)) {
      log.trace('Skipping session middleware', { [ATTR_URL_PATH]: request.path });
      return next();
    }

    return await generatedSessionMiddleware(request, response, next);
  };
}

/**
 * Resolves a rate-limiting identity key for an incoming Express request.
 *
 * Uses `session:<sessionID>` only when an established session with persisted application data
 * is present (ignoring uninitialized sessions so cookie-rejecting clients cannot bypass limits
 * with a fresh UUID per request). Falls back to a SHA-256 hash of the normalized client IP so
 * raw IP addresses are not stored in Redis keys and rotating `User-Agent` headers cannot bypass limits.
 */
function resolveRateLimitKey(request: Request): string {
  // oxlint-disable-next-line typescript/no-unnecessary-condition
  if (request.session !== undefined && Object.keys(request.session).some((key) => key !== 'cookie')) {
    return `session:${request.sessionID}`;
  }

  const rawIp = request.ip ?? request.socket.remoteAddress ?? 'unknown';
  const normalizedIp = rawIp === 'unknown' ? rawIp : ipKeyGenerator(rawIp);
  const digest = createHash('sha256').update(normalizedIp).digest('hex');
  return `anon:${digest}`;
}

type RateLimitMiddleware_ServerConfig = Pick<ServerConfig, 'RATE_LIMIT_ENABLED' | 'RATE_LIMIT_MAX_REQUESTS' | 'RATE_LIMIT_WINDOW_SECONDS' | 'SESSION_KEY_PREFIX' | 'SESSION_STORAGE_TYPE'>;

/**
 * Creates named global rate-limiting middleware backed by `express-rate-limit`.
 *
 * Active in production when `RATE_LIMIT_ENABLED` is true. Uses Redis across pods when
 * `SESSION_STORAGE_TYPE=redis` (with `passOnStoreError: true` so transient Redis outages fail open)
 * and `express-rate-limit`'s built-in memory store otherwise.
 */
export function createRateLimitMiddleware(isProduction: boolean, serverConfig: RateLimitMiddleware_ServerConfig): RequestHandler {
  const log = createLogger('express/middleware/rateLimitMiddleware');

  if (!isProduction || !serverConfig.RATE_LIMIT_ENABLED) {
    log.info(!isProduction ? 'Rate limiting is disabled in non-production environments' : 'Rate limiting is disabled by configuration');

    return function rateLimitMiddleware(_request, _response, next) {
      next();
    };
  }

  const ignorePatterns = [
    '/__manifest', //
    '/api/buildinfo',
    '/api/health',
    '/api/livez',
    '/api/locales/*/*',
    '/api/readyz',
    '/assets/**',
    '/auth/backchannel-logout',
    '/favicon.ico',
    '/.well-known/jwks.json',
  ];

  const windowMs = serverConfig.RATE_LIMIT_WINDOW_SECONDS * 1000;
  const store = serverConfig.SESSION_STORAGE_TYPE === 'redis' ? new RedisRateLimitStore(serverConfig.SESSION_KEY_PREFIX) : undefined;

  const generatedRateLimitMiddleware = rateLimit({
    windowMs,
    limit: serverConfig.RATE_LIMIT_MAX_REQUESTS,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    passOnStoreError: true,
    // CDCP intentionally runs `trust proxy: true` behind Azure Application Gateway / NGINX Ingress.
    validate: { trustProxy: false },
    ...(store ? { store } : {}),
    logger: {
      error: (error) => {
        log.error(error instanceof Error ? error : 'Rate limit store error', {
          [ATTR_ERROR_TYPE]: 'rate_limit_store_error',
        });
      },
      warn: (error) => {
        log.warn(error instanceof Error ? error : 'Rate limit validation warning', {
          [ATTR_ERROR_TYPE]: 'rate_limit_warning',
        });
      },
    },
    skip: (request) => shouldIgnore(ignorePatterns, request.path),
    keyGenerator: resolveRateLimitKey,
    handler: (request, response) => {
      log.warn('Request rate limit exceeded', {
        [ATTR_ERROR_TYPE]: 'rate_limit_exceeded',
        [ATTR_URL_PATH]: request.path,
      });
      response.setHeader('Cache-Control', 'no-store');
      response.status(429).json({ error: 'Too many requests. Please try again later.' });
    },
  });

  // Named wrapper preserves a stable Express OpenTelemetry middleware span name.
  return function rateLimitMiddleware(request, response, next) {
    return generatedRateLimitMiddleware(request, response, next);
  };
}
