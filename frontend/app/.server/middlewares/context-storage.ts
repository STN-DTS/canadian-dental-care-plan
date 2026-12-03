import type { MiddlewareFunction, RouterContextProvider } from 'react-router';

import { ROOT_CONTEXT, context as otelContext } from '@opentelemetry/api';
import { Option } from 'effect';
import { AsyncLocalStorage } from 'node:async_hooks';

import { throwAppError } from '~/.server/utils/error-utils';
import { ErrorCodes } from '~/errors/error-codes';

/** Request-scoped routing values preserved for the current middleware chain. */
type ContextStorage = Readonly<{
  context: Readonly<RouterContextProvider>;
  request: Request;
  url: URL;
}>;

const contextStorage = new AsyncLocalStorage<ContextStorage>();

function getStore(getterName: string): ContextStorage {
  const store = contextStorage.getStore();

  if (!store) {
    throwAppError('Request context is unavailable.', ErrorCodes.PLT_CTX_REQUEST_STORE_UNAVAILABLE);
  }

  return store;
}

/**
 * Establishes request-scoped `AsyncLocalStorage` for the current React Router
 * middleware chain.
 *
 * Register this middleware on a parent or root route so descendant middleware,
 * loaders, and actions can read the current router context, request, and URL.
 */
export const contextStorageMiddleware: MiddlewareFunction<Response> = async ({ context, request, url }, next) => {
  return await contextStorage.run({ context, request, url }, async () => await next());
};

/**
 * Runs `fn` detached from both the current request's `AsyncLocalStorage` and
 * active OpenTelemetry context.
 *
 * Use around background refreshes and shared lazy resource initialization so
 * detached async work neither retains the triggering request's router context
 * nor attributes logs, spans, or errors to that request.
 */
export function runOutsideRequestContext<T>(fn: () => T): T {
  return contextStorage.exit(() => otelContext.with(ROOT_CONTEXT, fn));
}

/**
 * Returns the current request's `RouterContextProvider`, or `undefined` when
 * called outside an active request scope.
 */
export function findContext(): Option.Option<Readonly<RouterContextProvider>> {
  return Option.fromUndefinedOr(contextStorage.getStore()?.context);
}

/**
 * Returns the current request's `RouterContextProvider`.
 *
 * @throws {AppError} When called outside an active request scope established by
 * `contextStorageMiddleware`.
 */
export function getContext(): Readonly<RouterContextProvider> {
  return getStore('getContext').context;
}

/**
 * Returns the current request.
 *
 * @throws {AppError} When called outside an active request scope established by
 * `contextStorageMiddleware`.
 */
export function getRequest(): Request {
  return getStore('getRequest').request;
}

/**
 * Returns the current parsed request URL.
 *
 * @throws {AppError} When called outside an active request scope established by
 * `contextStorageMiddleware`.
 */
export function getUrl(): URL {
  return getStore('getUrl').url;
}
