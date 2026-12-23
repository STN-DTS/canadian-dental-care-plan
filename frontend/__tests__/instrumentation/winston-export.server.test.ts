import { SeverityNumber, SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { expect, test } from 'vitest';
import { z } from 'zod';

const execFileAsync = promisify(execFile);
const frontendDirectory = fileURLToPath(new URL('../../', import.meta.url));
const logRecordSchema = z.object({
  hrTime: z.tuple([z.number(), z.number()]),
  hrTimeObserved: z.tuple([z.number(), z.number()]),
  severityNumber: z.number().optional(),
  severityText: z.string(),
  body: z.string(),
  attributes: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
  eventName: z.string().optional(),
  spanContext: z.object({ traceId: z.string(), spanId: z.string(), traceFlags: z.number() }).optional(),
});
const documentFailureRecordSchema = logRecordSchema.extend({
  body: z.enum(['Document upload failed during authentication or request.', 'Document upload failed with HTTP 404.']),
  attributes: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.strictObject({ httpStatusCode: z.number() })])),
});

test('the application preload preserves event schemas, severity and privacy through its real log sinks', async () => {
  const auditDirectory = await mkdtemp(join(tmpdir(), 'cdcp-audit-export-'));
  const payloads: Buffer[] = [];
  const collector = createServer(async (request, response) => {
    const chunks: Buffer[] = [];

    for await (const chunk of request) {
      chunks.push(Buffer.from(chunk));
    }

    const body = Buffer.concat(chunks);
    payloads.push(request.headers['content-encoding'] === 'gzip' ? gunzipSync(body) : body);
    response.writeHead(200, { 'content-type': 'application/x-protobuf' }).end();
  });
  collector.listen(0, '127.0.0.1');

  try {
    await once(collector, 'listening');
    const address = collector.address();

    if (!address || typeof address === 'string') {
      throw new Error('Expected a loopback collector address');
    }

    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [
        fileURLToPath(import.meta.resolve('tsx/cli')),
        '--conditions',
        'development',
        '--import',
        './app/instrumentation/telemetry.server.ts',
        '--input-type=module',
        '--eval',
        `
          import assert from 'node:assert/strict';
          import { context, logs, trace } from '@opentelemetry/api';
          import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-proto';
          import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
          import { Option, Redacted } from 'effect';
          import express from 'express';
          import { once } from 'node:events';
          import { Headers } from 'undici';
          import { DocumentUploadRepositoryDefaultConfig } from './app/.server/domain/repositories/configs/document-upload-repository-default-config.ts';
          import { DefaultDocumentUploadRepository } from './app/.server/domain/repositories/document-upload-repository-default.ts';
          import { RouterContextProvider } from 'react-router';
          import { appContext } from './app/.server/context/app-context.ts';
          import { userContext } from './app/.server/context/user-context.ts';
          import { DefaultAuditService } from './app/.server/audit/audit-service.ts';
          import { createCacheProvider } from './app/.server/caching/global-cache.ts';
          import { contextStorageMiddleware } from './app/.server/middlewares/context-storage.ts';
          import { DefaultDocumentUploadService } from './app/.server/domain/services/document-upload-service.ts';
          import { createRequestLoggerMiddleware } from './app/.server/express-server/middleware.ts';
          import { DefaultHttpClient } from './app/.server/http/http-client.ts';
          import { DefaultLogger } from './app/.server/logging/logger-default.ts';
          import { singleton } from './app/.server/utils/instance-registry.ts';
          import { redisErrorType } from './app/.server/data/redis/redis-error-type.ts';
          import { AppError } from './app/errors/app-error.ts';
          import { ErrorCodes } from './app/errors/error-codes.ts';
          import { operationalErrorCode } from './app/instrumentation/operational-error-type.ts';
          import { ATTR_CDCP_ERROR_CODE } from './app/instrumentation/log-attributes.ts';
          import { maskApplicationConfirmationCode } from './app/.server/logging/mask-application-confirmation-code.ts';
          import { createWinstonInstance } from './app/.server/logging/winston-factory.ts';

          const exportLogs = OTLPLogExporter.prototype.export;
          OTLPLogExporter.prototype.export = function (records, resultCallback) {
            for (const { hrTime, hrTimeObserved, severityNumber, severityText, body, attributes, eventName, spanContext } of records) {
              console.log('OTEL_TEST_RECORD:' + JSON.stringify({ hrTime, hrTimeObserved, severityNumber, severityText, body, attributes, eventName, spanContext }));
            }
            exportLogs.call(this, records, resultCallback);
          };
          const exportSpans = OTLPTraceExporter.prototype.export;
          OTLPTraceExporter.prototype.export = function (spans, resultCallback) {
            for (const span of spans) {
              const { name, kind, attributes, events, status } = span;
              console.log('OTEL_TEST_SPAN:' + JSON.stringify({ name, kind, attributes, events, status, spanContext: span.spanContext() }));
            }
            exportSpans.call(this, spans, resultCallback);
          };

          const winston = createWinstonInstance({
            LOG_LEVEL: 'info',
            AUDIT_LOG_ENABLED: true,
            AUDIT_LOG_DIRNAME: process.env.AUDIT_TEST_DIRECTORY,
            AUDIT_LOG_FILENAME: 'audit-%DATE%',
          });
          assert.equal(winston.transports.length, 3);
          singleton('winstonLogger', () => winston);
          const logger = new DefaultLogger(winston, 'winston-export-test');
          logger.error('Synthetic Redis connection failed', {
            'error.type': redisErrorType(Object.assign(new Error('operational-person@example.test operational-token-canary 000-000-000'), { code: 'ECONNREFUSED' })),
            [ATTR_CDCP_ERROR_CODE]: operationalErrorCode(Object.assign(new Error('operational-token-canary'), { code: 'ECONNREFUSED' })),
          });
          logger.error('Synthetic known exception', {
            'error.type': redisErrorType(new TypeError('operational-token-canary')),
          });
          class SyntheticOperationalError extends Error {}
          logger.error('Synthetic custom exception', {
            'error.type': redisErrorType(new SyntheticOperationalError('operational-token-canary')),
          });
          logger.error('Synthetic unknown failure', {
            'error.type': redisErrorType({ name: 'untrusted-error-name-canary' }),
          });
          logger.info('Synthetic dependency request finished', {
            'org.event.category': 'application',
            'org.operation.outcome': 'success',
            'org.retry.count': 2,
          });
          logger.http('Suppressed successful HTTP diagnostic');
          logger.info('Synthetic request-path diagnostic', {
            'url.path': '/en/documents/upload',
          });
          logs.getLogger('sink-canary').emit({
            severityNumber: 9,
            severityText: 'info',
            body: 'Synthetic SDK request-path diagnostic',
            attributes: { 'url.path': '/en/application/summary' },
          });
          logger.info('Synthetic backend request finished', {
            'url.full': "https://backend.example.test/dental-care/appeal-upload-eligible/pp/v1/esdc_clients(esdc_clientnumber='000-000-000%20path-person%40example.test%20path-token-canary')",
            'url.path': '/dental-care/doc-metadata/pp/v1/esdc_clients(00000000-0000-0000-0000-000000000001)/Microsoft.Dynamics.CRM.esdc_UploadEvidentiaryDocuments',
          });
          logger.info('Synthetic application confirmation received', {
            'cdcp.application.confirmation_code': maskApplicationConfirmationCode('12345678'),
            'url.path': '/en/application/confirmation',
          });

          const token = 'document-token-canary';
          const transportError = Object.assign(new Error('document-person@example.invalid 999999997 999 999 998 999-999-999\\r\\n' + token, {
            cause: new Error('document-nested-token-canary'),
          }), {
            details: 'document-person@example.invalid 999999997 ' + token,
          });
          const documentConfig = new DocumentUploadRepositoryDefaultConfig({
            INTEROP_DOCUMENT_UPLOAD_PROVIDER: 'default',
            INTEROP_API_BASE_URI: 'https://interop.example.test',
            INTEROP_DOCUMENT_UPLOAD_SPO_UPLOAD_DOCUMENT_PATHNAME: '/client-correspondence/document-upload/upload/v1/api/SPOUploadDocument',
            INTEROP_DOCUMENT_UPLOAD_SCAN_PATHNAME: '/client-correspondence/document-upload/upload/v1/api/Scan',
            INTEROP_API_SUBSCRIPTION_KEY: Redacted.make('subscription-key'),
            INTEROP_API_MAX_RETRIES: 0,
            INTEROP_API_BACKOFF_MS: 0,
            EWDU_ENCAPSULATION_PASSWORD: Redacted.make('password'),
            EWDU_ENCAPSULATION_USERNAME: 'username',
            EWDU_PROGRAM_ACTIVITY_ID: 'activity',
            INTEROP_DOCUMENT_UPLOAD_OAUTH_CLIENT_ID: Redacted.make('client'),
            INTEROP_DOCUMENT_UPLOAD_OAUTH_CLIENT_SECRET: Redacted.make('secret'),
            INTEROP_DOCUMENT_UPLOAD_OAUTH_ISSUER: 'https://identity.example.test',
            INTEROP_DOCUMENT_UPLOAD_OAUTH_SCOPE: 'test.scope',
          });
          let failDocumentIdentity = false;
          let failDocumentHttp = false;
          const documentHttpClient = new DefaultHttpClient({ countHttpStatus() {}, incrementCounter() {}, recordHistogram() {} });
          documentHttpClient.getFetchFn = () => async (_url, init) => {
            assert.equal(new Headers(init.headers).get('authorization'), 'Bearer ' + token);
            if (failDocumentHttp) {
              return new Response('document-response-body-canary', { status: 404 });
            }
            throw transportError;
          };
          const documentRepository = new DefaultDocumentUploadRepository(
            documentConfig,
            documentHttpClient,
            { getAccessToken: async () => {
              if (failDocumentIdentity) {
                throw new AppError('document-identity-token-canary', ErrorCodes.AUTH_OIDC_APP_IDENTITY_FETCH_FAILED, {
                  cause: new Error('document-nested-token-canary'),
                });
              }
              return Redacted.make(token);
            } },
          );
          const documentService = new DefaultDocumentUploadService(
            { mapDocumentUploadRequestDtoToEntity: async () => ({
              filename: 'document-filename-canary.txt', binary: 'dGVzdA==',
              subjectPersonIdentificationID: 'client', documentCategoryText: 'receipt',
              originalDocumentCreationDate: '2026-10-06', originalDocumentLastModifiedDate: '2026-10-06',
              transactionEntryUserID: 'user', persist: true, commit: true,
              unexpected: 'document-undeclared-field-canary',
            }) },
            documentRepository,
            { createAudit() {} },
          );
          const documentUploadRequest = {
            clientNumber: 'client', fileName: 'document-filename-canary.txt', binary: 'dGVzdA==',
            evidentiaryDocumentTypeId: 'receipt', userId: 'user',
            uploadDate: Temporal.Instant.from('2026-10-06T00:00:00Z'),
            lastModifiedDate: Temporal.Instant.from('2026-10-06T00:00:00Z'),
          };
          winston.level = 'trace';
          const documentResult = await trace.getTracer('winston-export-test').startActiveSpan(
            'Synthetic upload context',
            {},
            trace.setSpanContext(context.active(), { traceId: '1'.repeat(32), spanId: '2'.repeat(16), traceFlags: 1, isRemote: true }),
            async span => {
              try {
                const documentContext = new RouterContextProvider();
                documentContext.set(userContext, { id: 'user', mocked: false, sin: '999999997' });
                const documentUrl = new URL('https://localhost/en/protected/documents');
                let result;
                await contextStorageMiddleware({ context: documentContext, params: {}, request: new Request(documentUrl), url: documentUrl, pattern: '' }, async () => {
                  result = await documentService.uploadDocument(documentUploadRequest);
                  assert.equal(result.status, 'error');
                  failDocumentIdentity = true;
                  assert.equal((await documentService.uploadDocument(documentUploadRequest)).status, 'error');
                  failDocumentIdentity = false;
                  failDocumentHttp = true;
                  assert.equal((await documentService.uploadDocument(documentUploadRequest)).status, 'error');
                  return new Response();
                });
                return result;
              } finally {
                span.end();
              }
            },
          );

          process.env.NODE_ENV = 'development';
          const developmentWinston = createWinstonInstance({
            LOG_LEVEL: 'error',
            AUDIT_LOG_ENABLED: false,
          });
          const developmentLogger = new DefaultLogger(developmentWinston, 'document-upload-dev-test');
          developmentLogger.error(documentResult.error, { 'error.type': 'document_upload_network' });
          const developmentFinished = once(developmentWinston, 'finish');
          developmentWinston.end();
          await developmentFinished;
          developmentWinston.close();
          process.env.NODE_ENV = 'production';

          winston.level = 'trace';
          const cacheKey = 'cache-person@example.invalid-999999997-cache-key-token-canary';
          const cacheValue = 'cache-value-token-canary';
          process.env.NODE_ENV = 'development';
          const developmentCache = await createCacheProvider('COUNTRY_SERVICE_ALL', 2, 'TEST', logger);
          await developmentCache.set({ key: cacheKey, value: cacheValue });
          assert.equal(await developmentCache.get({ key: cacheKey }), cacheValue);
          await developmentCache.set({ key: 'ALL', value: 'countries' });
          assert.equal(await developmentCache.get({ key: 'ALL' }), 'countries');
          await developmentCache.disconnect();
          process.env.NODE_ENV = 'production';
          const cache = await createCacheProvider('COUNTRY_SERVICE_ALL', 1, 'TEST', logger);
          assert.equal(await cache.get({ key: cacheKey }), undefined);
          await cache.set({ key: cacheKey, value: cacheValue });
          assert.equal(await cache.get({ key: cacheKey }), cacheValue);
          await cache.delete({ key: cacheKey });
          await cache.disconnect();
          const unlistedCache = await createCacheProvider('CACHE_STORE_TOKEN_CANARY_999999997', 1, 'TEST', logger);
          await unlistedCache.set({ key: cacheKey, value: cacheValue });
          assert.equal(await unlistedCache.get({ key: cacheKey }), cacheValue);
          await unlistedCache.disconnect();
          const failingLogger = {
            trace(message) {
              if (typeof message === 'string' && message.includes('lookup hit')) {
                throw new Error('cache-event-failure-token-canary');
              }
            },
            debug() {},
            info() {},
            warn() {},
            error() { throw new Error('cache-fallback-failure-token-canary'); },
          };
          const failingCache = await createCacheProvider('COUNTRY_SERVICE_ALL', 1, 'TEST', failingLogger);
          await failingCache.set({ key: cacheKey, value: cacheValue });
          assert.equal(await failingCache.get({ key: cacheKey }), cacheValue);
          await failingCache.disconnect();
          logger.trace('Synthetic trace diagnostic');
          logger.debug('Synthetic debug diagnostic');
          logger.http('Synthetic HTTP request completed');
          logger.warn('Synthetic warning diagnostic');
          winston.level = 'info';

          const app = express();
          app.use(createRequestLoggerMiddleware(true));
          app.all('/status/:status', (request, response) => response.status(Number(request.params.status)).end());
          app.get('/abort', (_request, response) => response.destroy());
          app.use((_request, response) => response.send('ok'));
          const server = app.listen(0, '127.0.0.1');
          await once(server, 'listening');
          const address = server.address();
          assert.ok(address && typeof address !== 'string');
          const origin = 'http://127.0.0.1:' + address.port;
          try {
            for (const path of [
              '/en/application/confirmation?sin=999999998&email=sink-person%40example.invalid&token=query-token-canary',
              '/status/302',
              '/status/404',
              '/status/503',
              '/api/readyz',
            ]) {
              const response = await fetch(origin + path, { redirect: 'manual', headers: { connection: 'close' } });
              await response.text();
            }
            await assert.rejects(fetch(origin + '/abort', { headers: { connection: 'close' } }));
            winston.level = 'http';
            for (const status of [200, 302]) {
              const response = await fetch(origin + '/status/' + status, { method: 'POST', redirect: 'manual', headers: { connection: 'close' } });
              assert.equal(response.status, status);
              await response.text();
            }
          } finally {
            await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
          }

          winston.level = 'error';
          logger.info('Suppressed ordinary diagnostic');
          winston.level = 'audit';
          const auditService = new DefaultAuditService();
          trace.getTracer('winston-export-test').startActiveSpan('Synthetic audit context', span => {
            auditService.createAudit('auth.session-created', {
              userId: 'auth-actor-001',
              sin: '999999998',
              invalidSin: '999999999',
              email: 'sink-person@example.invalid',
              token: 'sink-token-canary',
              details: { secret: 'nested-audit-canary' },
              error: new Error('arbitrary-error-canary'),
            });
            span.end();
          });
          auditService.createAudit('letters.pdf.get', { userId: 'spoofed-actor-canary', letterId: 'audit-letter-001' });
          auditService.createAudit('application-submit.confirmed', {
            applicationId: 'c48267e0-f11c-4624-bba2-3501b2c33aa1',
            confirmationCode: '2476124092174',
            sin: '999999998',
            email: 'sink-person@example.invalid',
            token: 'sink-token-canary',
          });
          auditService.createAudit('protected-renewal-submit.confirmed', {
            applicationId: 'not-a-uuid',
            confirmationCode: '999999998',
          });
          auditService.createAudit('auth.session-destroyed', { userId: '999-999-999' });
          auditService.createAudit('auth.session-destroyed', { userId: 'sink-person@example.invalid' });
          auditService.createAudit('auth.session-destroyed', { userId: 'Bearer sink-token-canary' });
          const requestUser = { id: 'context-actor-001', mocked: false, sin: '999999997' };
          const requestContext = new RouterContextProvider();
          requestContext.set(userContext, requestUser);
          const requestUrl = new URL('https://localhost/en/protected/profile');
          await contextStorageMiddleware({ context: requestContext, params: {}, request: new Request(requestUrl), url: requestUrl, pattern: '' }, async () => {
            new DefaultAuditService(requestUser).createAudit('client-eligibility.number.get', { email: 'sink-person@example.invalid', token: 'sink-token-canary' });
            return new Response();
          });

          winston.level = 'trace';
          const { appContainer } = await import('./app/.server/app-container.ts');
          const { getSessionStorages } = await import('./app/.server/context/session-storages-context.ts');
          const { startDocumentUploadState, updateDocumentUploadState } = await import('./app/.server/routes/helpers/document-upload-route-helpers.ts');
          const { saveStatusState, startStatusState } = await import('./app/.server/routes/helpers/status-route-helpers.ts');
          const { saveProtectedApplicationState } = await import('./app/.server/routes/helpers/protected-application-route-helpers.ts');
          const { ProtectedApplicationStorageKey } = await import('./app/.server/routes/data/session-storage-keys.ts');
          singleton('serverEnv', () => ({
            CDCP_WEBSITE_APPLY_URL_EN: 'https://example.test/apply',
            CDCP_WEBSITE_APPLY_URL_FR: 'https://example.test/demande',
            ENABLED_FEATURES: [],
            ENABLED_MOCKS: [],
            SESSION_STORAGE_TYPE: 'memory',
            SESSION_KEY_PREFIX: 'SESSION:',
            SESSION_EXPIRES_SECONDS: 60,
            SESSION_STORAGE_TTL_OFFSET_SECONDS: 10,
            SESSION_STORAGE_MEMORY_MAX_SIZE: 100,
            SESSION_STORAGE_CACHE_TTL_SECONDS: 30,
            SESSION_STORAGE_CLIENT_APPLICATION_TTL_SECONDS: 30,
          }));
          const routeSession = { id: '', find: () => Option.none(), initialize() {} };
          const routeContext = new RouterContextProvider();
          routeContext.set(appContext, { appContainer: appContainer(), session: routeSession });
          const flowId = '00000000-0000-4000-8000-000000000003';
          const routeUrl = new URL('https://localhost/en/protected/documents/upload');
          await contextStorageMiddleware({ context: routeContext, params: {}, request: new Request(routeUrl), url: routeUrl, pattern: '' }, async () => {
            for (const sessionId of ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222']) {
              routeSession.id = sessionId;
              await startDocumentUploadState({ id: flowId });
              await updateDocumentUploadState({
                id: flowId,
                params: { lang: 'en' },
                state: { documents: [{ id: 'doc', fileName: 'document-person@example.invalid 999999997 document-token-canary.txt', fileSize: 1, documentType: 'receipt', status: 'uploaded' }] },
              });
              await startStatusState({ id: flowId });
              await saveStatusState({ id: flowId, params: { lang: 'en' }, state: { statusCheckResult: { statusId: 'document-token-canary' } } });
              await getSessionStorages().protectedApplication.set(new ProtectedApplicationStorageKey({ flowId }), {
                id: flowId, channelCode: 'protected', context: 'intake', lastUpdatedOn: '2026-07-01T12:00:00Z',
                applicationYear: { taxYear: '2025' }, children: [], email: 'document-person@example.invalid',
              });
              await saveProtectedApplicationState({ params: { id: flowId, lang: 'en' }, state: { email: 'document-person@example.invalid' } });
            }
            return new Response();
          });
          const finished = once(winston, 'finish');
          winston.end();
          await finished;
          winston.close();
        `,
      ],
      {
        cwd: frontendDirectory,
        env: {
          PATH: process.env.PATH,
          NODE_ENV: 'production',
          OTEL_NODE_ENABLED_INSTRUMENTATIONS: 'winston',
          OTEL_NODE_RESOURCE_DETECTORS: 'none',
          OTEL_API_KEY: 'local-synthetic-key',
          OTEL_LOGS_ENDPOINT: `http://127.0.0.1:${address.port}/v1/logs`,
          OTEL_TRACES_ENDPOINT: `http://127.0.0.1:${address.port}/v1/traces`,
          OTEL_LOGS_EXPORT_INTERVAL_MILLIS: '10',
          OTEL_TRACES_SAMPLER: 'parentbased_always_off',
          AUDIT_TEST_DIRECTORY: auditDirectory,
        },
        timeout: 20_000,
      },
    );

    const exported = Buffer.concat(payloads).toString('utf8');
    const recordPrefix = 'OTEL_TEST_RECORD:';
    expect(stdout).not.toContain('document-token-canary');
    expect(stderr).toContain('BentoCache diagnostic logging failed');
    const records = stdout
      .split('\n')
      .filter((line) => line.startsWith(recordPrefix))
      .map((line) => z.union([logRecordSchema, documentFailureRecordSchema]).parse(JSON.parse(line.slice(recordPrefix.length))));
    const spanPrefix = 'OTEL_TEST_SPAN:';
    const spanSchema = z.object({
      name: z.string(),
      kind: z.number(),
      attributes: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
      events: z.array(z.unknown()),
      status: z.object({ code: z.number(), message: z.string().optional() }),
      spanContext: z.object({ traceId: z.string(), spanId: z.string() }),
    });
    const spans = stdout
      .split('\n')
      .filter((line) => line.startsWith(spanPrefix))
      .map((line) => spanSchema.parse(JSON.parse(line.slice(spanPrefix.length))));
    const dependencies = spans.filter((span) => span.kind === SpanKind.CLIENT);
    expect(dependencies).toHaveLength(2);
    const uploadFailure = dependencies.find((span) => span.attributes['http.response.status_code'] === 404);
    expect(uploadFailure).toMatchObject({
      name: 'http.client.document-scan-api.spo-upload-document.posts',
      attributes: { 'http.request.method': 'POST', 'http.response.status_code': 404, 'error.type': '404' },
      events: [],
      status: { code: SpanStatusCode.ERROR, message: 'HTTP 404' },
    });
    expect(Object.keys(uploadFailure?.attributes ?? {}).sort()).toEqual(['error.type', 'http.request.method', 'http.response.status_code']);
    expect(dependencies.every((span) => span.spanContext.traceId === '1'.repeat(32))).toBe(true);
    const files = (await readdir(auditDirectory)).filter((file) => file.endsWith('.log'));
    expect(files).toHaveLength(1);
    const auditFile = join(auditDirectory, files[0]!);
    const auditOutput = await readFile(auditFile, 'utf8');
    expect((await stat(auditFile)).mode & 0o777).toBe(0o666 & ~process.umask());
    const jsonRecordSchema = z.record(z.string(), z.unknown());
    const fileRecords = auditOutput
      .trim()
      .split('\n')
      .map((line) => jsonRecordSchema.parse(JSON.parse(line)));
    const consoleRecords = stdout
      .split('\n')
      .filter((line) => line.startsWith('{'))
      .map((line) => jsonRecordSchema.parse(JSON.parse(line)));
    const consoleOutput = consoleRecords.map((record) => JSON.stringify(record)).join('\n');

    expect(exported).toContain('Synthetic dependency request finished');
    expect(exported).toContain('Synthetic HTTP request completed');
    expect(exported).toContain('org.event.category');
    expect(exported).toContain('application');
    expect(exported).toContain('org.operation.outcome');
    expect(exported).toContain('org.retry.count');
    expect(exported).not.toContain('local-synthetic-key');
    expect(consoleOutput).toContain('Synthetic dependency request finished');
    expect(consoleOutput).toContain('Synthetic HTTP request completed');
    expect(consoleRecords).toContainEqual(expect.objectContaining({ message: 'Document upload failed during authentication or request.', 'error.type': 'document_upload_failed' }));
    const documentFailures = records.filter((record) => record.body === 'Document upload failed during authentication or request.');
    expect(documentFailures).toHaveLength(3);
    const httpFailure = records.find((record) => record.body === 'Document upload failed with HTTP 404.');
    expect(httpFailure).toMatchObject({ severityNumber: SeverityNumber.ERROR, severityText: 'error', attributes: { 'error.type': 'document_upload_failed', 'http.response.status_code': 500, errorCode: 'API-DOC-0005', meta: { httpStatusCode: 404 } } });
    expect(Object.keys(httpFailure?.attributes ?? {}).sort()).toEqual(
      ['correlationId', 'error.type', 'errorCode', 'exception.message', 'exception.stacktrace', 'exception.type', 'http.response.status_code', 'httpStatusCode', 'label', 'meta', 'timestamp'].sort(),
    );
    const httpEndpoint = records.find((record) => record.body === 'HTTP response returned an error status');
    expect(httpEndpoint).toMatchObject({
      severityNumber: SeverityNumber.WARN,
      attributes: {
        'cdcp.operation.name': 'http.client.document-scan-api.spo-upload-document.posts',
        'http.request.method': 'POST',
        'server.address': 'interop.example.test',
        'url.path': '/client-correspondence/document-upload/upload/v1/api/SPOUploadDocument',
        'http.response.status_code': 404,
      },
    });
    expect(consoleRecords).toContainEqual(expect.objectContaining({ message: 'HTTP response returned an error status', 'url.path': '/client-correspondence/document-upload/upload/v1/api/SPOUploadDocument' }));

    for (const record of documentFailures) {
      expect(record).toMatchObject({ severityNumber: SeverityNumber.ERROR, severityText: 'error', attributes: { errorCode: 'API-DOC-0005' } });
      expect(['document_upload_failed', 'document_upload_network']).toContain(record.attributes['error.type']);
      expect([
        ['correlationId', 'error.type', 'errorCode', 'exception.message', 'exception.stacktrace', 'exception.type', 'httpStatusCode', 'label', 'timestamp'].sort(),
        ['correlationId', 'error.type', 'errorCode', 'exception.message', 'exception.stacktrace', 'exception.type', 'http.response.status_code', 'httpStatusCode', 'label', 'timestamp'].sort(),
      ]).toContainEqual(Object.keys(record.attributes).sort());
    }

    for (const output of [exported, consoleOutput]) {
      expect(output).toContain('Synthetic Redis connection failed');
      expect(output).toContain('cdcp.error.code');
      expect(output).toContain('ECONNREFUSED');
      expect(output).toContain('TypeError');
      expect(output).toContain('SyntheticOperationalError');
      expect(output).toContain('_OTHER');
      expect(output).not.toContain('untrusted-error-name-canary');
      expect(output).not.toContain('operational-person');
      expect(output).not.toContain('operational-token-canary');
      expect(output).toContain('Synthetic backend request finished');
      expect(output).toContain('/dental-care/appeal-upload-eligible/pp/v1/esdc_clients([REDACTED])');
      expect(output).toContain('[REDACTED]');
      expect(output).not.toContain('000-000-000');
      expect(output).not.toContain('path-person');
      expect(output).not.toContain('path-token-canary');
      expect(output).not.toContain('00000000-0000-0000-0000-000000000001');
      expect(output).toContain('/en/documents/upload');
      expect(output).toContain('/en/application/confirmation');
      expect(output).toContain('****5678');
      expect(output).not.toContain('12345678');
      expect(output).toContain('********92174');
      expect(output).not.toContain('2476124092174');
    }

    for (const output of [exported, stdout, stderr, auditOutput]) {
      for (const canary of [
        '2476124092174',
        'not-a-uuid',
        '999999997',
        '999999998',
        '999999999',
        '999 999 998',
        '999-999-999',
        'document-person',
        'document-token-canary',
        'document-identity-token-canary',
        'document-nested-token-canary',
        'document-filename-canary',
        'document-response-body-canary',
        'document-undeclared-field-canary',
        'cache-person',
        'cache-key-token-canary',
        'cache-value-token-canary',
        'cache-event-failure-token-canary',
        'cache-fallback-failure-token-canary',
        'CACHE_STORE_TOKEN_CANARY',
        'sink-person',
        'sink-token-canary',
        'query-token-canary',
        'nested-audit-canary',
        'arbitrary-error-canary',
        'spoofed-actor-canary',
      ]) {
        expect(output).not.toContain(canary);
      }

      expect(output).not.toContain('Suppressed ordinary diagnostic');
      expect(output).not.toContain('Suppressed successful HTTP diagnostic');
    }

    expect(stdout).not.toContain('%j');
    expect(consoleOutput).not.toContain('%j');

    for (const [message, level, severityNumber] of [
      ['Synthetic trace diagnostic', 'trace', SeverityNumber.TRACE],
      ['Synthetic debug diagnostic', 'debug', SeverityNumber.DEBUG],
      ['BentoCache memory-only: lookup miss (store=COUNTRY_SERVICE_ALL, key=[redacted])', 'trace', SeverityNumber.TRACE],
      ['BentoCache memory-only: lookup hit (store=COUNTRY_SERVICE_ALL, key=[redacted], graced=false)', 'trace', SeverityNumber.TRACE],
      ['BentoCache memory-only: lookup hit (store=COUNTRY_SERVICE_ALL, key=ALL, graced=false)', 'trace', SeverityNumber.TRACE],
      ['BentoCache memory-only: entry write completed (store=COUNTRY_SERVICE_ALL, key=[redacted])', 'debug', SeverityNumber.DEBUG],
      ['BentoCache memory-only: entry deletion completed (store=COUNTRY_SERVICE_ALL, key=[redacted])', 'debug', SeverityNumber.DEBUG],
      ['Synthetic dependency request finished', 'info', SeverityNumber.INFO],
      ['Synthetic HTTP request completed', 'http', SeverityNumber.DEBUG4],
      ['Synthetic warning diagnostic', 'warn', SeverityNumber.WARN],
      ['Synthetic Redis connection failed', 'error', SeverityNumber.ERROR],
    ] as const) {
      const record = records.find((entry) => entry.body === message);
      expect(record).toMatchObject({ severityNumber, severityText: level });
      expect(record?.eventName).toBeUndefined();
    }

    for (const record of records.filter((entry) => entry.body.startsWith('BentoCache '))) {
      expect(record.attributes).toMatchObject({ label: 'winston-export-test' });
      expect(Object.keys(record.attributes).filter((key) => ['key', 'value', 'store', 'graced', 'cdcp.cache.key'].includes(key))).toEqual([]);
    }

    for (const message of ['Synthetic request-path diagnostic', 'Synthetic SDK request-path diagnostic']) {
      const record = records.find((entry) => entry.body === message);
      expect(record?.attributes['url.path']).toBe(message === 'Synthetic request-path diagnostic' ? '/en/documents/upload' : '/en/application/summary');
    }

    for (const sessionId of ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222']) {
      for (const message of ['Document upload session state started', 'Document upload session state updated', 'Status session state started', 'Status session state saved', 'Application session state saved']) {
        const record = records.find((entry) => entry.body === message && entry.attributes['session.id'] === sessionId);
        expect(record).toMatchObject({
          severityNumber: SeverityNumber.DEBUG,
          severityText: 'debug',
          attributes: { 'session.id': sessionId, 'cdcp.session.key': '00000000-0000-4000-8000-000000000003' },
        });
        expect(record?.eventName).toBeUndefined();
        expect(Object.keys(record?.attributes ?? {}).sort()).toEqual(['cdcp.session.key', 'label', 'session.id', 'timestamp'].sort());
        expect(consoleRecords).toContainEqual(expect.objectContaining({ message, 'session.id': sessionId, 'cdcp.session.key': '00000000-0000-4000-8000-000000000003' }));
      }
    }

    const completions = records.filter((record) => record.eventName === 'cdcp.http.request.completed');
    // At the info level, only the 503 completion is emitted; 1xx-4xx and aborted completions use http.
    expect(completions).toHaveLength(3);
    expect(completions.map((record) => record.attributes['http.response.status_code'])).toEqual(expect.arrayContaining([200, 302, 503]));

    for (const record of completions) {
      const attributes = record.attributes;
      const status = Number(attributes['http.response.status_code']);
      expect(attributes['url.path']).toBe(`/status/${status}`);
      expect(attributes['otel.event.name']).toBeUndefined();
      expect(record.severityText).toBe(status >= 500 ? 'error' : 'http');
      expect(record.severityNumber).toBe(status >= 500 ? SeverityNumber.ERROR : SeverityNumber.DEBUG4);
      expect(attributes['http.request.method']).toBe(status < 400 ? 'POST' : 'GET');
    }

    const consoleCompletions = consoleRecords.filter((record) => record['otel.event.name'] === 'cdcp.http.request.completed');
    expect(consoleCompletions).toHaveLength(3);

    for (const record of consoleCompletions) {
      const status = Number(record['http.response.status_code']);
      expect(record['http.request.method']).toBe(status < 400 ? 'POST' : 'GET');
      expect(record['url.path']).toBe(`/status/${status}`);
    }

    const auditRecords = records.filter((record) => record.eventName === 'cdcp.audit.recorded');
    expect(auditRecords).toHaveLength(8);
    const expectedAuditActors = new Map<unknown, string | undefined>([
      ['auth.session-created', 'auth-actor-001'],
      ['auth.session-destroyed', undefined],
      ['letters.pdf.get', 'anonymous'],
      ['application-submit.confirmed', 'anonymous'],
      ['protected-renewal-submit.confirmed', 'anonymous'],
      ['client-eligibility.number.get', 'context-actor-001'],
    ]);
    expect(auditRecords.filter((record) => record.attributes['cdcp.audit.event_id'] === 'auth.session-destroyed')).toHaveLength(3);

    for (const record of auditRecords) {
      const attributes = record.attributes;
      const timestamp = BigInt(record.hrTime[0]) * 1_000_000_000n + BigInt(record.hrTime[1]);
      const observedTimestamp = BigInt(record.hrTimeObserved[0]) * 1_000_000_000n + BigInt(record.hrTimeObserved[1]);
      expect(record.severityText).toBe('audit');
      expect(record.severityNumber).toBe(SeverityNumber.INFO);
      expect(timestamp).toBeGreaterThan(0n);
      expect(observedTimestamp).toBeGreaterThanOrEqual(timestamp);
      expect(expectedAuditActors.has(attributes['cdcp.audit.event_id'])).toBe(true);
      expect(attributes['cdcp.user.id']).toBe(expectedAuditActors.get(attributes['cdcp.audit.event_id']));
      expect(Object.keys(attributes)).toContain('cdcp.audit.event_id');
      expect(Object.hasOwn(attributes, 'cdcp.user.id')).toBe(expectedAuditActors.get(attributes['cdcp.audit.event_id']) !== undefined);
      expect(Object.keys(attributes).filter((key) => !['cdcp.audit.event_id', 'cdcp.user.id', 'cdcp.letter.id', 'cdcp.application.id', 'cdcp.application.confirmation_code', 'label', 'timestamp'].includes(key))).toEqual([]);
    }

    const actorRecord = auditRecords.find((record) => record.attributes['cdcp.audit.event_id'] === 'auth.session-created');
    expect(actorRecord?.spanContext?.traceId).toHaveLength(32);
    expect(actorRecord?.spanContext?.spanId).toHaveLength(16);
    expect(actorRecord?.spanContext?.traceFlags).toBe(0);
    expect(auditRecords.find((record) => record.attributes['cdcp.audit.event_id'] === 'letters.pdf.get')?.attributes['cdcp.letter.id']).toBe('audit-letter-001');
    expect(auditRecords.find((record) => record.attributes['cdcp.audit.event_id'] === 'application-submit.confirmed')?.attributes).toMatchObject({
      'cdcp.application.id': 'c48267e0-f11c-4624-bba2-3501b2c33aa1',
      'cdcp.application.confirmation_code': '********92174',
    });
    const rejectedConfirmationRecord = auditRecords.find((record) => record.attributes['cdcp.audit.event_id'] === 'protected-renewal-submit.confirmed');
    expect(rejectedConfirmationRecord?.attributes['cdcp.application.id']).toBeUndefined();
    expect(rejectedConfirmationRecord?.attributes['cdcp.application.confirmation_code']).toBeUndefined();

    for (const sinkRecords of [fileRecords, consoleRecords.filter((record) => record.message === 'Audit event recorded')]) {
      expect(sinkRecords).toHaveLength(8);

      for (const record of sinkRecords) {
        expect(record.level).toBe('audit');
        expect(record['otel.event.name']).toBe('cdcp.audit.recorded');
        expect(expectedAuditActors.has(record['cdcp.audit.event_id'])).toBe(true);
        expect(record['cdcp.user.id']).toBe(expectedAuditActors.get(record['cdcp.audit.event_id']));
        expect(Object.hasOwn(record, 'cdcp.user.id')).toBe(expectedAuditActors.get(record['cdcp.audit.event_id']) !== undefined);
        expect(typeof record.timestamp).toBe('string');
        expect(
          Object.keys(record).every((key) =>
            ['level', 'message', 'label', 'timestamp', 'otel.event.name', 'cdcp.audit.event_id', 'cdcp.user.id', 'cdcp.letter.id', 'cdcp.application.id', 'cdcp.application.confirmation_code', 'trace_id', 'span_id', 'trace_flags'].includes(key),
          ),
        ).toBe(true);
      }

      expect(sinkRecords.find((record) => record['cdcp.audit.event_id'] === 'application-submit.confirmed')).toMatchObject({
        'cdcp.application.id': 'c48267e0-f11c-4624-bba2-3501b2c33aa1',
        'cdcp.application.confirmation_code': '********92174',
      });
      const rejectedSinkRecord = sinkRecords.find((record) => record['cdcp.audit.event_id'] === 'protected-renewal-submit.confirmed');
      expect(rejectedSinkRecord?.['cdcp.application.id']).toBeUndefined();
      expect(rejectedSinkRecord?.['cdcp.application.confirmation_code']).toBeUndefined();
    }

    expect(stderr).not.toContain('log records will not be automatically sent');
  } finally {
    await Promise.all([
      new Promise<void>((resolve, reject) => {
        collector.close((error) => (error ? reject(error) : resolve()));
      }),
      rm(auditDirectory, { recursive: true, force: true }),
    ]);
  }
}, 30_000);
