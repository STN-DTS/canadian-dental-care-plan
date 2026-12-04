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
 * Runs `fn` outside both the current request's `AsyncLocalStorage` (`contextStorage`)
 * and the active OpenTelemetry context (`ROOT_CONTEXT`).
 *
 * **Use for work or resources owned by the process that outlive the triggering request:**
 * - Fire-and-forget background tasks (for example, `AppIdentityTokenCache.refreshInBackground`).
 * - Lazy initialization of process-lifetime sockets, listeners, and timers triggered by a
 *   request (for example, `GlobalCacheRegistry` `NodeRedisBus` Pub/Sub connections and lazy
 *   `getRedisClient()` startup).
 *
 * **Do not use for foreground work awaited by the current request** (such as normal loaders,
 * actions, outbound HTTP requests, or cache cold misses): detaching foreground work severs
 * dependency spans, `traceparent` propagation, and log/error correlation from the waiting
 * request. Request-scoped getters (`getContext()`, `getSessionStorages()`, `getUser()`,
 * `getUrl()`) throw `PLT-CTX-0001` inside `fn`, and optional getters return empty values.
 *
 * Uses call-time `contextStorage.exit()` and `otelContext.with(ROOT_CONTEXT, ...)` rather
 * than a module-load `AsyncLocalStorage.snapshot()`, because Vite's dev `ssrLoadModule`
 * loads server modules inside the first HTTP request's active OpenTelemetry span.
 *
 * @param fn - Callback to execute detached from request ALS and OpenTelemetry context.
 * @returns The return value (or promise) produced by `fn`.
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
