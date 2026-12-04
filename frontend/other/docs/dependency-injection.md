# Dependency Injection

The frontend server uses [InversifyJS](https://inversify.io/) to wire
server-only services, repositories, mappers, validators, health checks, and
configuration.

## Bootstrap and request access

- [`app-container.ts`](../../app/.server/app-container.ts) lazily creates one
  process-wide `Container` configured with `{ defaultScope: 'Singleton' }` and
  wraps it in [`DefaultAppContainerProvider`](../../app/.server/app-container-provider.ts)
  (`get`, `find`, `getAll`, `findAll`).
- [`express-server/app-context.ts`](../../app/.server/express-server/app-context.ts)
  attaches `{ appContainer, session }` to every request's React Router
  `RouterContextProvider` via `appContext`.
- Loaders, actions, and middleware read services through
  `context.get(appContext).appContainer.get(TYPES.MyService)` (or
  `getAppContext()` inside `contextStorageMiddleware`).

## Service identifiers (`TYPES`)

All DI tokens live in [`types-constant.ts`](../../app/.server/constants/types-constant.ts)
and are assigned runtime `Symbol.for(...)` values by
[`assignServiceIdentifiers`](../../app/.server/utils/service-identifier-utils.ts)
while preserving compile-time `ServiceIdentifier<T>` inference.
`DefaultAppContainerProvider` logs `symbol.description` at `trace` level (and
`constructor.name` for class bindings).

## Container modules

Bindings are organized by layer under
[`app/.server/container-modules/`](../../app/.server/container-modules/):

| Module                                  | Responsibility                                                                                                                                |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `configs-container-module.ts`           | `ClientConfig` (cached `getClientEnv()`) and `ServerConfig` (`getEnv()`). Loaded first so later modules can inspect `ServerConfig`.           |
| `auth-container-module.ts`              | `BearerTokenResolver`, `HealthTokenRolesExtractor`.                                                                                           |
| `caching-container-module.ts`           | `CacheFactory`.                                                                                                                               |
| `health-container-module.ts`            | `HealthCheck` multi-bindings (feature- and session-type-gated via `.when(...)`).                                                              |
| `mappers-container-module.ts`           | Domain DTO mappers.                                                                                                                           |
| `repositories-container-module.ts`      | Domain repositories, conditionally switching between default and mock implementations via `ENABLED_MOCKS` / provider config.                  |
| `routes-container-module.ts`            | Route state mappers, resolvers, and `SecurityHandler`.                                                                                        |
| `routes-validators-container-module.ts` | Route validator factories.                                                                                                                    |
| `services-container-module.ts`          | Domain services, `AppIdentity*`, `AuditService`, `BuildInfoService`, `HttpClient`, `InstrumentationService`, `RaoidcService`, `RedisService`. |
| `web-container-module.ts`               | Web-layer mappers, repositories, services, and validators (`Dynatrace`, `HCaptcha`, `RaoidcSessionValidator`).                                |

## Scope policy (`defaultScope: 'Singleton'`)

The container uses `defaultScope: 'Singleton'`, and bindings omit redundant
`.inSingletonScope()` calls:

- **DI classes must not hold request-scoped or mutable per-request state.**
  Never store `Request`, `Session`, `RouterContextProvider`, `UserContext`,
  applicant data, or mutable per-request flags on `this.*`. Pass per-request
  inputs as method parameters, or store request-scoped state in React Router's
  `RouterContextProvider` (see [middleware.md](./middleware.md)) and
  user-scoped state in [session storage](./session-storage.md).
- **Why not `defaultScope: 'Transient'`:** Inversify's `Transient` scope is
  per-`get()` resolution (not per HTTP request). Under `Transient`, resolving
  a graph such as `SecurityHandler` allocates dozens of instances per call,
  explicit singletons still capture transient dependencies, and any stateful
  singleton (`ApplicationYearService`, `BuildInfoService`,
  `HealthTokenRolesExtractor`) silently loses its cache if `.inSingletonScope()`
  is forgotten.
- **Selective transient bindings:** Use `.inTransientScope()` only if a future
  class genuinely requires fresh mutable state per resolution.

## Container singletons vs. `instance-registry.ts`

Process-wide infrastructure that must survive Vite development module reloads
and close explicitly on graceful shutdown lives in
[`instance-registry.ts`](../../app/.server/utils/instance-registry.ts) rather
than solely inside the Inversify container (for example: `serverEnv`,
`clientEnv`, `redisClient`, `globalCacheRegistry`, `httpProxyAgents`,
`sessionStore`, `winstonLogger`). Shutdown hooks are wired in
[`express-server/server.ts`](../../app/.server/express-server/server.ts).

## Adding a binding and testing

1. Decorate the implementation class with `@injectable()` and constructor
   dependencies with `@inject(TYPES.*)`.
2. Add the token to [`types-constant.ts`](../../app/.server/constants/types-constant.ts)
   and bind it in the matching container module.
3. In unit tests, prefer instantiating the class directly with
   `vitest-mock-extended` mocks and `createTestCacheFactory()`. When testing
   container module wiring directly, instantiate
   `new Container({ defaultScope: 'Singleton' })` to match production scope
   semantics.
