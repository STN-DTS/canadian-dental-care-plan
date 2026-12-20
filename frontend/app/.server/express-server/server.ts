import { ATTR_URL_PATH } from '@opentelemetry/semantic-conventions';
import compression from 'compression';
import { Option } from 'effect';
import express from 'express';
import sourceMapSupport from 'source-map-support';

import { closeGlobalCaches } from '~/.server/caching/global-cache';
import { closeRedisClient } from '~/.server/data/redis/redis-client';
import { DYNATRACE_RUM_PROXY_MOUNT_PATH, createDynatraceRumProxy } from '~/.server/express-server/dynatrace-rum-proxy';
import { createRateLimitMiddleware, createRequestLoggerMiddleware, createResponseMaxListenersMiddleware, createSecurityHeadersMiddleware, createSessionMiddleware } from '~/.server/express-server/middleware';
import { createGlobalErrorHandler } from '~/.server/express-server/request-handlers';
import { configureDevServer, configureDevStaticAssets } from '~/.server/express-server/server-dev';
import { configureProductionServer, configureProductionStaticAssets } from '~/.server/express-server/server-prod';
import { configureGracefulShutdown } from '~/.server/express-server/shutdown';
import { closeProxyAgents } from '~/.server/http/http-proxy';
import { createLogger } from '~/.server/logging';
import { ATTR_CDCP_REDIRECT_TARGET, ATTR_CDCP_RUNTIME_MODE, ATTR_CDCP_SERVER_LISTEN_TARGET, ATTR_CDCP_SESSION_STORAGE } from '~/.server/logging/log-attributes';
import { getEnv } from '~/.server/utils/env-utils';
import { DynatraceRumConfig } from '~/.server/web/configs/dynatrace-rum-config';

console.log('Starting Canadian Dental Care Plan server...');
const log = createLogger('express');

log.info('Validating runtime environment...');
const environment = getEnv();
log.info('Runtime environment validation passed 🎉');

const isProduction = environment.NODE_ENV === 'production';
const port = process.env.PORT ?? '3000'; // TODO :: add this to env schema

log.info('Installing source map support');
sourceMapSupport.install();

log.info('Initializing Express server', { [ATTR_CDCP_RUNTIME_MODE]: environment.NODE_ENV });
const app = express();

log.info('Disabling X-Powered-By response header');
app.disable('x-powered-by');

log.info('Enabling reverse proxy support');
app.set('trust proxy', true);

log.info('Configuring express middlewares...');

log.info('Increasing response max listeners to prevent EventEmitter warnings');
app.use(createResponseMaxListenersMiddleware());

// Mount the isolated Dynatrace RUM proxy before compression, request logging, session,
// applicant rate-limiting, and React Router so RUM traffic never touches Redis sessions or applicant quotas.
const dynatraceRumConfig = new DynatraceRumConfig(environment);
const dynatraceRumProxy = createDynatraceRumProxy(dynatraceRumConfig);

if (Option.isSome(dynatraceRumProxy)) {
  log.info('Mounting Dynatrace RUM proxy router');
  app.use(DYNATRACE_RUM_PROXY_MOUNT_PATH, dynatraceRumProxy.value.router);
}

log.info('Compression middleware');
const compressionMiddleware = compression();
app.use(compressionMiddleware);

log.info('Logging middleware');
app.use(createRequestLoggerMiddleware(isProduction));

if (isProduction) {
  configureProductionStaticAssets(app);
} else {
  configureDevStaticAssets(app);
}

log.info('Security headers middleware');
app.use(createSecurityHeadersMiddleware());

log.info('Configuring session middleware', { [ATTR_CDCP_SESSION_STORAGE]: environment.SESSION_STORAGE_TYPE });
app.use(await createSessionMiddleware(isProduction, environment));

log.info('Configuring rate limit middleware');
app.use(createRateLimitMiddleware(isProduction, environment));

/**
 * Redirect Protected Apply
 *
 * Redirects all HTTP requests for protected apply pages (English and French) to the corresponding "application" pages.
 *
 * TODO: Remove this redirect after the legacy "/:lang/protected/apply" and "/:lang/protege/demander" URLs have been deprecated
 * and unused in production for at least 6 months.
 */
app.all(['/:lang/protected/apply{/*splat}', '/:lang/protege/demander{/*splat}'], (req, res) => {
  const { lang } = req.params;
  const isFrench = lang === 'fr';
  const basePath = isFrench ? 'protege/demande' : 'protected/application';
  const redirectUrl = `/${lang}/${basePath}`;
  log.debug('Redirecting legacy protected application route', { [ATTR_URL_PATH]: req.path, [ATTR_CDCP_REDIRECT_TARGET]: redirectUrl });
  res.redirect(302, redirectUrl);
});

/**
 * Redirect Public Apply
 *
 * Redirects all HTTP requests for public apply pages (English and French) to the corresponding "application" pages.
 *
 * TODO: Remove this redirect after the legacy "/:lang/apply" and "/:lang/demander" URLshave been deprecated
 * and unused in production for at least 6 months.
 */
app.all(['/:lang/apply{/*splat}', '/:lang/demander{/*splat}'], (req, res) => {
  const { lang } = req.params;
  const isFrench = lang === 'fr';
  const basePath = isFrench ? 'demande' : 'application';
  const redirectUrl = `/${lang}/${basePath}`;
  log.debug('Redirecting legacy public application route', { [ATTR_URL_PATH]: req.path, [ATTR_CDCP_REDIRECT_TARGET]: redirectUrl });
  res.redirect(302, redirectUrl);
});

let closeDevServer: (() => Promise<void>) | undefined;

if (isProduction) {
  await configureProductionServer(app);
} else {
  closeDevServer = await configureDevServer(app);
}

log.info('Registering global error handler');
app.use(createGlobalErrorHandler());

log.info('Server initialization completed successfully');
const server = app.listen(port, () => {
  log.info(`Listening on http://localhost:${port}/`, { [ATTR_CDCP_SERVER_LISTEN_TARGET]: port });
});
server.on('error', (error: Error) => {
  log.error(error);
  process.exit(1);
});

configureGracefulShutdown(server, {
  onShutdown: [closeDevServer, Option.getOrUndefined(Option.map(dynatraceRumProxy, (proxy) => proxy.close)), closeProxyAgents, closeGlobalCaches, closeRedisClient],
});
