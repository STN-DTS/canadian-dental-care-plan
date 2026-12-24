// @vitest-environment node

import { RouterContextProvider, UNSAFE_decodeViaTurboStream, createRequestHandler } from 'react-router';
import type { MiddlewareFunction, RouteObject, ServerBuild } from 'react-router';

import type { Counter } from '@opentelemetry/api';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { AppContainerProvider } from '~/.server/app-container-provider';
import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import type { InstrumentationService } from '~/.server/observability/instrumentation-service';
import { getDocumentUploadFormUrl, startDocumentUploadState } from '~/.server/routes/helpers/document-upload-route-helpers';
import { withAppErrorResponses } from '~/.server/utils/app-error-boundary';
import type { Session } from '~/.server/web/session';
import { HttpStatusCodes } from '~/constants/http-status-codes';
import { handleError } from '~/entry.server';
import { AppError } from '~/errors/app-error';
import { ErrorCodes } from '~/errors/error-codes';
import * as uploadIndexRoute from '~/routes/protected/documents/upload/upload-index';

vi.mock(import('~/.server/routes/helpers/document-upload-route-helpers'), () => ({
  getDocumentUploadFormUrl: vi.fn(),
  startDocumentUploadState: vi.fn(),
}));

const routes: RouteObject[] = [
  {
    id: 'root',
    path: '/',
    children: [
      {
        id: 'protected/documents/layout',
        children: [
          {
            id: 'protected/documents/upload/upload-index-en',
            path: ':lang/protected/documents/upload',
          },
          {
            id: 'protected/documents/upload/upload-index-fr',
            path: ':lang/protege/documents/televerser',
          },
        ],
      },
    ],
  },
];

function createServer(layoutMiddleware: MiddlewareFunction<Response>) {
  const logger = mock<Logger>();
  vi.mocked(createLogger).mockReturnValue(logger);
  const counter = mock<Counter>();
  const instrumentationService = mock<InstrumentationService>();
  instrumentationService.createCounter.mockReturnValue(counter);
  const appContainer = mock<AppContainerProvider>();
  appContainer.get.calledWith(TYPES.InstrumentationService).mockReturnValue(instrumentationService);
  const context = new RouterContextProvider();
  context.set(appContext, { appContainer, session: mock<Session>() });

  const uploadIndexModule = uploadIndexRoute as unknown as NonNullable<ServerBuild['routes'][string]>['module'];

  const build: ServerBuild = {
    entry: {
      module: {
        default(_request, status, headers, entry) {
          return new Response(JSON.stringify({ errors: entry.staticHandlerContext.errors }), {
            status,
            headers: { ...Object.fromEntries(headers.entries()), 'Content-Type': 'application/json' },
          });
        },
        handleError,
      },
    },
    routes: {
      root: { id: 'root', path: '/', module: { default: () => null, ErrorBoundary: () => null } },
      'protected/documents/layout': { id: 'protected/documents/layout', parentId: 'root', module: { default: () => null, middleware: [layoutMiddleware] } },
      'protected/documents/upload/upload-index-en': {
        id: 'protected/documents/upload/upload-index-en',
        parentId: 'protected/documents/layout',
        path: ':lang/protected/documents/upload',
        module: uploadIndexModule,
      },
      'protected/documents/upload/upload-index-fr': {
        id: 'protected/documents/upload/upload-index-fr',
        parentId: 'protected/documents/layout',
        path: ':lang/protege/documents/televerser',
        module: uploadIndexModule,
      },
    },
    assets: { entry: { imports: [], module: '' }, routes: {}, url: '', version: '' },
    publicPath: '/',
    assetsBuildDirectory: 'build/client',
    future: {},
    ssr: true,
    isSpaMode: false,
    prerender: [],
    routeDiscovery: { mode: 'initial', manifestPath: '/__manifest' },
  };

  const handler = createRequestHandler(withAppErrorResponses(build, routes), 'production');
  return async (path: string) => await handler(new Request(`http://localhost${path}`), context);
}

async function decodeData(response: Response): Promise<unknown> {
  if (!response.body) {
    throw new Error('Expected a React Router data stream');
  }

  const decoded = await UNSAFE_decodeViaTurboStream(response.body, globalThis);
  await decoded.done;
  return decoded.value;
}

describe('protected/documents/upload/upload-index', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  describe.each([
    { locale: 'en', path: '/en/protected/documents/upload', formPath: '/en/protected/documents/upload/upload-123' },
    { locale: 'fr', path: '/fr/protege/documents/televerser', formPath: '/fr/protege/documents/televerser/upload-123' },
  ])('$locale ($path)', ({ path, formPath }) => {
    it('routes direct-request middleware errors through the document error boundary instead of returning a plain-text resource error', async () => {
      const serverFetch = createServer(() => {
        throw new Error('Expected applicant.PersonName[0].PersonGivenName[0] to be defined');
      });

      const response = await serverFetch(path);
      const body = await response.text();

      expect(response.status).toBe(500);
      expect(response.headers.get('content-type')).not.toContain('text/plain');
      expect(JSON.parse(body).errors).toHaveProperty('root');
      expect(body).not.toContain('PersonGivenName');
    });

    it('adapts AppErrors thrown during direct and .data requests so the error boundary receives public details', async () => {
      const expectedError = {
        status: 503,
        statusText: '',
        internal: false,
        data: {
          name: 'AppError',
          errorCode: ErrorCodes.API_APPLICANT_FIND_BY_SIN_FAILED,
          correlationId: 'AB-123456',
        },
      };
      const serverFetch = createServer(() => {
        throw new AppError('synthetic-private-message', ErrorCodes.API_APPLICANT_FIND_BY_SIN_FAILED, {
          correlationId: 'AB-123456',
          httpStatusCode: HttpStatusCodes.SERVICE_UNAVAILABLE,
        });
      });

      const docResponse = await serverFetch(path);
      const docBody = await docResponse.text();

      expect(docResponse.status).toBe(503);
      expect(JSON.parse(docBody).errors).toEqual({ root: expectedError });
      expect(docBody).not.toContain('synthetic-private-message');

      const dataResponse = await serverFetch(`${path}.data`);
      const dataResult = await decodeData(dataResponse);

      expect(dataResponse.status).toBe(503);
      expect(dataResult).toEqual({ 'protected/documents/layout': { error: expectedError } });
      expect(JSON.stringify(dataResult)).not.toContain('synthetic-private-message');
    });

    it('preserves the redirect to the upload form on success', async () => {
      vi.mocked(startDocumentUploadState).mockResolvedValue({ id: 'upload-123' } as Awaited<ReturnType<typeof startDocumentUploadState>>);
      vi.mocked(getDocumentUploadFormUrl).mockReturnValue(formPath);
      const serverFetch = createServer(async (_args, next) => await next());

      const response = await serverFetch(path);

      expect(response.status).toBe(302);
      expect(response.headers.get('location')).toBe(formPath);
    });
  });
});
