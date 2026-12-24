/**
 * Lets route error boundaries receive public error details in production.
 *
 * In production, React Router replaces any `Error` thrown by a loader, action or
 * middleware with "Unexpected Server Error", but sends route error responses as-is.
 * Every AppError is therefore rethrown as a route error response carrying only its
 * status, error code and correlation ID, and any other unexpected `Error` thrown
 * within a correlated request is rethrown as a 500 route error response carrying
 * only the request correlation ID.
 *
 * Resource routes have no error boundary, so direct requests to them keep the
 * original error. Data (`.data`) requests are always adapted.
 */
import type { ErrorResponse, LoaderFunction, LoaderFunctionArgs, RouteObject, ServerBuild } from 'react-router';

import { trace } from '@opentelemetry/api';

import { getCorrelationId } from '~/.server/context/correlation-context';
import { ATTR_CDCP_CORRELATION_ID } from '~/.server/logging/log-attributes';
import { recordError } from '~/.server/utils/otel-instrumentation-utils';
import { matchRouteId } from '~/.server/utils/server-build-utils';
import { HttpStatusCodes } from '~/constants/http-status-codes';
import { isAppError } from '~/errors/app-error';
import type { AppError } from '~/errors/app-error';

type ServerAppError = AppError;

type HandlerArgs = Pick<LoaderFunctionArgs, 'context' | 'request' | 'url'>;

const adaptedBuilds = new WeakMap<ServerBuild, ServerBuild>();

/**
 * Returns a copy of `build` whose route handlers convert AppErrors. The original build
 * is left untouched because span naming reads its middleware names.
 *
 * This ensures that only public error details are exposed to the client, while full error
 * information is recorded in server logs.
 *
 * @param build The server build containing route definitions.
 * @param routes The array of route objects to match against.
 * @returns A new server build with adapted route handlers.
 */
export function withAppErrorResponses(build: ServerBuild, routes: ReadonlyArray<RouteObject>): ServerBuild {
  const cached = adaptedBuilds.get(build);

  if (cached) {
    return cached;
  }

  const shouldAdapt = (args: HandlerArgs) => !isDirectResourceRequest(build, routes, args);
  const adaptedRoutes: ServerBuild['routes'] = {};

  for (const [id, route] of Object.entries(build.routes)) {
    if (!route) {
      adaptedRoutes[id] = route;
      continue;
    }

    const { loader, action, middleware } = route.module;
    const module = { ...route.module };

    if (loader) {
      const adaptedLoader: LoaderFunction = adaptErrors(loader, shouldAdapt);

      if (loader.hydrate !== undefined) {
        adaptedLoader.hydrate = loader.hydrate;
      }

      module.loader = adaptedLoader;
    }

    if (action) {
      module.action = adaptErrors(action, shouldAdapt);
    }

    if (middleware) {
      module.middleware = middleware.map((fn) => adaptErrors(fn, shouldAdapt));
    }

    adaptedRoutes[id] = { ...route, module };
  }

  const adapted = { ...build, routes: adaptedRoutes };
  adaptedBuilds.set(build, adapted);
  return adapted;
}

/**
 * Wraps a route handler to convert AppErrors and correlated unexpected Errors
 * into route error responses.
 *
 * @param handler The original route handler to wrap.
 * @param shouldAdapt A function that determines if the handler should be adapted.
 * @returns A new route handler that converts eligible errors into route error responses.
 */
function adaptErrors<Args extends HandlerArgs, Rest extends unknown[], Result>(handler: (args: Args, ...rest: Rest) => Result | Promise<Result>, shouldAdapt: (args: Args) => boolean): (args: Args, ...rest: Rest) => Promise<Result> {
  return async (args, ...rest) => {
    try {
      return await handler(args, ...rest);
    } catch (error) {
      if (!shouldAdapt(args)) {
        throw error;
      }

      if (isServerAppError(error)) {
        const correlationId = error.correlationId.trim() || getCorrelationId(args.context).trim();
        recordOnActiveSpan(error, correlationId);
        throw createRouteErrorResponse(error.httpStatusCode, { name: error.name, errorCode: error.errorCode, correlationId }, error);
      }

      if (Error.isError(error)) {
        const correlationId = getCorrelationId(args.context).trim();

        if (correlationId !== '') {
          recordOnActiveSpan(error, correlationId);
          throw createRouteErrorResponse(HttpStatusCodes.INTERNAL_SERVER_ERROR, { correlationId }, error);
        }
      }

      throw error;
    }
  };
}

/**
 * Determines if a request is for a direct resource, such as a static file, rather than a route with a loader or action.
 *
 * @param build The server build containing route definitions.
 * @param routes The array of route objects to match against.
 * @param param2 The handler arguments containing the request and URL.
 * @returns True if the request is a direct resource request, false otherwise.
 */
function isDirectResourceRequest(build: ServerBuild, routes: ReadonlyArray<RouteObject>, { request, url }: HandlerArgs): boolean {
  if (new URL(request.url).pathname.endsWith('.data')) {
    return false;
  }

  const routeId = matchRouteId(url.pathname, { routes, basename: build.basename });
  const routeModule: { default?: unknown; ErrorBoundary?: unknown } | undefined = routeId ? build.routes[routeId]?.module : undefined;
  return routeModule !== undefined && routeModule.default == null && routeModule.ErrorBoundary == null;
}

/**
 * Instrumentation only records thrown `Error`s, and the route error response that
 * replaces this error is not one.
 */
function recordOnActiveSpan(error: Error, correlationId: string): void {
  const span = trace.getActiveSpan();

  if (!span) {
    return;
  }

  recordError(span, error);

  if (correlationId) {
    span.setAttribute(ATTR_CDCP_CORRELATION_ID, correlationId);
  }
}

/**
 * Builds a React Router ErrorResponse with public payload `data` and attaches the
 * original Error non-enumerably so React Router passes it to `handleError` without
 * serializing it into the response body.
 */
function createRouteErrorResponse(status: number, data: unknown, error: Error): ErrorResponse {
  const response: ErrorResponse & { internal: false } = {
    status,
    statusText: '',
    internal: false,
    data,
  };

  Object.defineProperty(response, 'error', { value: error });
  return response;
}

/**
 * Checks the shape instead of using `instanceof` because the server build and the
 * Express server bundle separate copies of the AppError class.
 *
 * @param error The error object to check.
 * @returns True if the error is a ServerAppError, false otherwise.
 */
function isServerAppError(error: unknown): error is ServerAppError {
  return isAppError(error);
}
