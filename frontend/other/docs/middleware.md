# React Router Middleware

This application uses React Router middleware for request-level validation and for loading data shared by descendant routes. Express middleware is documented separately in [Express](./express.md).

## Request context

The Express request handler creates a `RouterContextProvider` for every request. It stores `appContext`, which provides:

- the request-scoped session
- the application dependency injection container

The root route also registers `contextStorageMiddleware`, which stores the current `RouterContextProvider`, `Request`, and `URL` in server-only `AsyncLocalStorage`. Use `getContext()`, `getRequest()`, and `getUrl()` when code needs those request-scoped values outside the route function arguments.

React Router middleware reads those dependencies and may add more specific values to the same context. Descendant middleware, loaders, and actions can then consume those values without repeating the lookup.

```mermaid
flowchart LR
  request[Express request] --> appContext[appContext]
  appContext --> localized[Localized layout]
  localized --> protected[Protected layout]
  protected --> section[Section layout]
  section --> route[Route loader or action]
```

Middleware runs from parent routes to child routes. Within one route, it runs in array order. Middleware that calls `next()` continues the chain; errors, responses, and redirects can stop it.

## Shared vs. route-local middleware

- **Shared middleware** lives in [`app/.server/middlewares/`](../../app/.server/middlewares/) (no `.server.ts` suffix needed inside `.server/`) with shared context definitions in [`app/.server/context/`](../../app/.server/context/). Examples include request async storage, CSRF protection, authentication, feature guards, and applicant/application resolution.
- **Route-local middleware** and its route-scoped context live beside the owning route with a `.server.ts` suffix (for example under `app/routes/protected/letters/` or `app/routes/protected/documents/`) when the data or guard applies only to that route subtree.

Inspect the `middleware` exports in `app/routes/` and the files in `app/.server/middlewares/` for the current registration order and available context getters.

CSRF token generation and validation are implemented in the server-only
[React Router CSRF module](../../app/.server/react-router/csrf.ts) and used by the
[token middleware](../../app/.server/middlewares/csrf-token.ts).
They use Node's `node:crypto` for random tokens and optional HMAC-SHA256 signing;
the browser-facing token provider and form input remain from `remix-utils`.

## Context consumers and async storage

Context getters (such as `getApplicant(context)` or route-local getters) fail fast with a `PLT-CTX-*` `AppError` when their producing middleware has not run. Register producing middleware on the nearest common parent layout rather than repeating service calls in child loaders or actions.

`contextStorageMiddleware` is registered in [`app/root.tsx`](../../app/root.tsx), so descendant server code outside route arguments can call `getContext()`, `getRequest()`, and `getUrl()` from [`context-storage.ts`](../../app/.server/middlewares/context-storage.ts). Each getter throws an `AppError` if called outside a handled request.

### Detaching background and shared work (`runOutsideRequestContext`)

Node.js `AsyncLocalStorage` and OpenTelemetry's active context propagate automatically into promises, timers, and event listeners created while handling a request. If work outlives the request or initializes process-wide shared state without detaching, it retains the triggering request's `RouterContextProvider` (`Request`, `URL`, `Session`, and `UserContext`) and stamps that request's `correlationId`, `trace_id`/`span_id`, and outbound `traceparent` onto unrelated background logs, spans, and errors.

Use `runOutsideRequestContext(fn)` from [`context-storage.ts`](../../app/.server/middlewares/context-storage.ts) to exit `contextStorage` and reset OpenTelemetry to `ROOT_CONTEXT`:

- **Use it for:**
  - Fire-and-forget background refreshes (for example, `AppIdentityTokenCache.refreshInBackground`).
  - Stale-while-revalidate background cache refreshes (handled automatically by `getOrSet()` in [`cache.ts`](../../app/.server/caching/cache.ts) when `grace` is enabled).
  - Lazy process-wide resource initialization triggered by the first request (for example, `GlobalCacheRegistry` creating `NodeRedisBus` Pub/Sub sockets and reconnect timers in [`global-cache.ts`](../../app/.server/caching/global-cache.ts)).
- **Do not use it for:**
  - Foreground work awaited by the current request (such as normal loaders, actions, repositories, or cold cache misses without `grace`). Those should stay attached so spans, `correlationId`, audit actors, and user log attributes belong to the active request.
  - Code that reads request-scoped getters (`getContext()`, `getSessionStorages()`, `getUser()`, `getUrl()`) — those throw `PLT-CTX-0001` inside a detached scope, and optional getters (`findContext()`, `findUser()`, `getCorrelationId()`) return empty values.

`runOutsideRequestContext` uses `contextStorage.exit()` and `otelContext.with(ROOT_CONTEXT, fn)` at call time rather than a module-load `AsyncLocalStorage.snapshot()`, because Vite's dev `ssrLoadModule` loads server modules inside the first HTTP request's active OpenTelemetry span.

## Adding middleware

- Put reusable React Router middleware in `app/.server/middlewares` (without the `.server.ts` suffix, since the `.server` directory already keeps modules server-only).
- Keep route-specific middleware and context beside the route that owns the rule (with `.server.ts`).
- Register shared data loaders on the nearest common parent layout, and attach leaf-only middleware directly to the leaf route so sibling routes do not pay for unused fetches.
- Run inexpensive feature checks before remote applicant, application, or session-backed lookups.
- Use separate contexts when the resolved types have different guarantees. In particular, do not replace `programApplicantContext` with the broader `applicantContext` on program-only routes.
- Preserve parent-child dependencies when moving routes (for example, middleware that calls `getApplicant(context)` requires `applicantMiddleware` on an ancestor layout).

## Tests

Direct tests for shared middleware live in `__tests__/.server/middlewares`; route-local middleware and layout wiring tests live beside the corresponding route tests under `__tests__/routes`.

Middleware tests should verify:

- the expected service or guard is called
- context is populated before `next()` runs
- the downstream response is returned
- failures stop the chain

Layout tests should verify the configured middleware and declaration order.
