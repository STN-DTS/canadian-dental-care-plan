import { renderToPipeableStream } from 'react-dom/server';
import type { RenderToPipeableStreamOptions } from 'react-dom/server';

import { createReadableStreamFromReadable } from '@react-router/node';
import type { ActionFunctionArgs, EntryContext, HandleErrorFunction, LoaderFunctionArgs, RouterContextProvider } from 'react-router';
import { ServerRouter, isRouteErrorResponse } from 'react-router';

import { ATTR_ERROR_TYPE, ATTR_HTTP_REQUEST_METHOD, ATTR_URL_PATH } from '@opentelemetry/semantic-conventions';
import { isbot } from 'isbot';
import { PassThrough } from 'node:stream';
import { I18nextProvider } from 'react-i18next';

import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import { getCorrelationId } from '~/.server/context/correlation-context';
import { createLogger } from '~/.server/logging';
import { ATTR_CDCP_RENDER_HANDLER } from '~/.server/logging/log-attributes';
import { createOtelInstrumentation } from '~/.server/observability/otel-instrumentation';
import { createRequestCounterInstrumentation } from '~/.server/observability/request-counter-instrumentation';
import { randomHexString } from '~/.server/utils/crypto-utils';
import { generateContentSecurityPolicy } from '~/.server/utils/csp-utils';
import { getLocale, initI18n } from '~/.server/utils/locale-utils';
import { ClientEnvProvider } from '~/components/client-env-context';
import { NonceProvider } from '~/components/nonce-context';
import { isAppError } from '~/errors/app-error';
import { isCorrelatedErrorPayload } from '~/errors/error-predicates';
import { getNamespaces } from '~/utils/locale-utils';

/**
 * Counts requests handled through React Router's data request path, including
 * client-side navigation requests.
 */
export function handleDataRequest(response: Response, { request, params, context }: LoaderFunctionArgs | ActionFunctionArgs) {
  const { appContainer } = context.get(appContext);
  const instrumentationService = appContainer.get(TYPES.InstrumentationService);
  instrumentationService.createCounter('http.server.requests').add(1);
  return response;
}

/**
 * Logs React Router request errors using the application logger instead of
 * React Router's default console output.
 */
export function handleError(error: unknown, { context, request }: Parameters<HandleErrorFunction>[1]) {
  const { appContainer } = context.get(appContext);
  // Avoid logging aborted requests because React Router cancellation and
  // race-condition handling can abort requests during normal operation.
  const log = createLogger('entry.server/handleError');

  if (!request.signal.aborted) {
    const isNonInternalRouteError = isRouteErrorResponse(error) && !('internal' in error && error.internal === true);
    let originalError = error;

    if (isNonInternalRouteError && 'error' in error && Error.isError(error.error) && (isAppError(error.error) || isCorrelatedErrorPayload(error.data))) {
      originalError = error.error;
    }

    const requestCorrelationId = getCorrelationId(context).trim();
    const applicationError = isAppError(originalError) ? originalError : undefined;
    const correlationId = applicationError ? applicationError.correlationId.trim() || requestCorrelationId : requestCorrelationId || (isNonInternalRouteError && isCorrelatedErrorPayload(error.data) ? error.data.correlationId : '');

    log.error(originalError, {
      [ATTR_ERROR_TYPE]: applicationError ? 'AppError' : 'react_router_request_failed',
      [ATTR_HTTP_REQUEST_METHOD]: request.method,
      [ATTR_URL_PATH]: new URL(request.url).pathname,
      ...(applicationError
        ? {
            correlationId,
            errorCode: applicationError.errorCode,
            'org.event.category': 'application',
          }
        : correlationId
          ? { correlationId }
          : {}),
    });

    const instrumentationService = appContainer.get(TYPES.InstrumentationService);
    instrumentationService.createCounter('http.server.requests.failed').add(1);
  }
}

export default async function handleRequest(request: Request, responseStatusCode: number, responseHeaders: Headers, routerContext: EntryContext, context: RouterContextProvider) {
  const { appContainer } = context.get(appContext);
  const log = createLogger('entry.server/handleRequest');
  const handlerFnName = isbot(request.headers.get('user-agent')) ? 'onAllReady' : 'onShellReady';
  log.debug('Handling document render request', {
    [ATTR_HTTP_REQUEST_METHOD]: request.method,
    [ATTR_URL_PATH]: new URL(request.url).pathname,
    [ATTR_CDCP_RENDER_HANDLER]: handlerFnName,
  });
  const instrumentationService = appContainer.get(TYPES.InstrumentationService);
  instrumentationService.createCounter('http.server.requests').add(1);

  const locale = getLocale(new URL(request.url));
  const routes = Object.values(routerContext.routeModules);
  const i18n = await initI18n(locale, getNamespaces(routes));
  const nonce = randomHexString(32);
  const env = appContainer.get(TYPES.ClientConfig);

  return await new Promise((resolve, reject) => {
    const userAgent = request.headers.get('user-agent');

    // Ensure requests from bots and SPA Mode renders wait for all content to load before responding
    // https://react.dev/reference/react-dom/server/renderToPipeableStream#waiting-for-all-content-to-load-for-crawlers-and-static-generation
    const readyOption: keyof RenderToPipeableStreamOptions =
      (userAgent && isbot(userAgent)) || routerContext.isSpaMode //
        ? 'onAllReady'
        : 'onShellReady';

    let shellRendered = false;
    let abortTimeout: ReturnType<typeof setTimeout> | undefined;

    const clearAbortTimeout = () => {
      if (abortTimeout !== undefined) {
        clearTimeout(abortTimeout);
        abortTimeout = undefined;
      }
    };

    const { pipe, abort } = renderToPipeableStream(
      <I18nextProvider i18n={i18n}>
        <NonceProvider nonce={nonce}>
          <ClientEnvProvider env={env}>
            <ServerRouter context={routerContext} url={request.url} nonce={nonce} />
          </ClientEnvProvider>
        </NonceProvider>
      </I18nextProvider>,
      {
        [readyOption]() {
          shellRendered = true;

          // @see: https://cheatsheetseries.owasp.org/cheatsheets/HTTP_Headers_Cheat_Sheet.html
          responseHeaders.set('Content-Type', 'text/html');
          responseHeaders.set('Content-Security-Policy', generateContentSecurityPolicy(nonce));

          const body = new PassThrough();
          const stream = createReadableStreamFromReadable(body);

          body.once('finish', clearAbortTimeout);
          body.once('close', clearAbortTimeout);
          body.once('error', clearAbortTimeout);

          resolve(new Response(stream, { headers: responseHeaders, status: responseStatusCode }));

          pipe(body);
        },
        onShellError(error) {
          clearAbortTimeout();
          reject(error);
        },
        onError(_error) {
          // eslint-disable-next-line no-param-reassign
          responseStatusCode = 500;

          // Log streaming rendering errors from inside the shell. Don't log
          // errors encountered during initial shell rendering since they'll
          // reject and get logged in handleDocumentRequest.
          if (shellRendered) {
            log.error(_error, { [ATTR_ERROR_TYPE]: 'react_stream_render_failed' });
          }
        },
        nonce,
      },
    );

    // Abort the streaming render pass after 10 seconds
    // to allow the rejected boundaries to be flushed
    // see: https://reactrouter.com/explanation/special-files#streamtimeout
    abortTimeout = setTimeout(abort, 10_000);
  });
}

export const instrumentations = [createOtelInstrumentation(), createRequestCounterInstrumentation()];
