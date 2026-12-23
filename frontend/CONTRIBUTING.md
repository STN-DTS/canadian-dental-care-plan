# Contributing

Guidance for changes to the Canadian Dental Care Plan frontend.

Read the [root contributing guide](../CONTRIBUTING.md) for shared workspace
setup, dependency management, formatting, and pull request guidance.
The commands below run from the repository root.

## Before you start

Complete the workspace setup in the [root guide](../CONTRIBUTING.md#before-you-start),
then:

1. Copy `frontend/.env.example` to `frontend/.env` and keep local credentials out of source control.
2. Read the relevant documentation under `frontend/other/docs/` before changing authentication, routes, eligibility, document upload, or telemetry.

Start the application with:

```sh
pnpm --filter @cdcp-rcsd/frontend run dev
```

Use `pnpm --filter @cdcp-rcsd/frontend run dbg` when debugging server code. Use package scripts for all
server starts because they preload the OpenTelemetry ESM modules.

## Code boundaries

- Keep server-only services, integrations, sessions, and secrets under
  `app/.server`. The OpenTelemetry preload belongs in
  `app/instrumentation/*.server.ts`, using the `.server.ts` suffix to keep it
  server-only.
- Keep route modules under `app/routes`.
- Use React Router loaders for reads and actions for mutations.
- Define English and French route paths together in the route configuration.
- Add or update English and French translations under `app/.server/locales`.
- Validate request data at route boundaries with Zod.
- Preserve CSRF protection, session handling, accessibility, and bilingual behavior.
- Follow existing components and utilities before adding new abstractions.

Do not expose server environment variables or service credentials to browser
code. Use the existing client environment configuration for values that must be
available in the browser.

## Component animations

`tw-animate-css` powers enter/exit animations: use `animation-duration-*` for
animations and Tailwind's `duration-*` for transitions (the `duration-*`
animation fallback is deprecated). Keep the 150ms dialog/dropdown timing and
delayed-open tooltip fade/zoom.

## Naming and API methods

Keep service and repository method names consistent:

- `get`: retrieve an expected result (throw or handle missing data explicitly)
- `find`: search when no result is valid (`Option`, `null`, `undefined`, or empty collection)
- `list`: retrieve a collection
- `create` / `update` / `delete`: persist, modify, or remove an entity

Prefer precise return types, readonly data where practical, and explicit error
behavior.

## Tests

Keep Vitest unit tests in `__tests__/` and Playwright browser tests in `e2e/`.
The [shared test setup](__tests__/setup-test-env.ts) mocks `@Traced()` as a
no-op by default; use `vi.unmock(import('~/.server/observability/decorator'))`
in tests that assert tracing.

```sh
pnpm test frontend/__tests__/path/to/test.ts       # focused unit test
pnpm run test:unit frontend/__tests__/path/to/test.ts  # watch mode
pnpm run check                                     # format, typecheck, lint
pnpm --filter @cdcp-rcsd/frontend run check        # typegen + tsc + oxlint
pnpm --filter @cdcp-rcsd/frontend run build        # required before Playwright
pnpm --filter @cdcp-rcsd/frontend run test:e2e     # Playwright suite
```

Run `typecheck` before standalone `lint` so generated route types exist.

## Dates and clocks

Use the global `Temporal` namespace (polyfilled only in `entry.client.tsx`;
native in Node 26) so Vitest fake timers work. Use `Temporal.PlainDate` for
birthdates/calendar dates and `Temporal.Instant` for timestamps; serialize
loader/session/API values as strings or numbers. See
[frontend-dates.instructions.md](../.github/instructions/frontend-dates.instructions.md)
for the full rules.

## Localization

Provide all user-facing copy and route paths in both English and French,
preload route namespaces via route `handle`, and verify language switching and
localized metadata.

## External services and mocks

Configure local values in `frontend/.env` and Playwright mocks in
`playwright.config.ts`. Use `ENABLED_FEATURES`, `ENABLED_MOCKS`, and
`INTEROP_DOCUMENT_UPLOAD_PROVIDER` to toggle optional journeys and mocks. Never
call real government or partner services from unit tests.

## Audit and user attribution

Use `AUDIT_EVENT_*` constants from
[audit-event-ids.ts](app/.server/audit/audit-event-ids.ts) and keep existing
IDs stable. Emit domain audit events from `.server/domain/services/` rather
than UI route loaders/actions (authentication lifecycle events in
`routes/auth/$.tsx` are the exception). `AuditService` receives the
authenticated user through its constructor. Only authentication audit events
accept a caller-supplied actor; use `userLogAttributes()` for ordinary log
attribution. See [audit records](other/docs/observability.md#audit-records).

## Dependency injection scopes

The Inversify container defaults to Transient scope: each resolution creates
new transient instances and reuses any cached singletons. Inject the optional request user with
`@inject(TYPES.AuthUser) @optional() user?: UserContext`; it is a Transient
dynamic value read from the request `AsyncLocalStorage` when the graph is
built. Resolve user-dependent services after `authMiddleware` on protected
routes, and never keep them across requests. A graph resolved before that
middleware has no authenticated user. Services must not call `findUser()` or
look up dependencies in the container themselves.

Bind only long-lived, request-independent dependencies with
`.inSingletonScope()`: configuration, clients, caches and cache owners, and
authentication session infrastructure. A singleton must never depend, even
transitively, on `TYPES.AuthUser` or `AuditService`.
Use `toResolvedValue` with explicit dependencies for factories so their
dependencies appear in the binding plan. The
[scope tests](__tests__/.server/app-container.test.ts) inspect plans for both
auth providers, both session stores, and the default and mocked binding
variants. They fail if a singleton reaches the request user, an opaque dynamic
value, or an opaque factory. Container modules must not use lifecycle or
planning hooks, `toFactory`, `toProvider`, or inject the container itself.

From the repository root, `pnpm run bench:container` compares a Singleton
default, a per-request child container and the production dynamic `AuthUser`,
with isolated memory caches, info-level logging without I/O and no downstream
requests. A local run measured mean DI overhead per
request of about 0.007 ms (Singleton), 0.017 ms (dynamic `AuthUser`) and
0.19 ms (child container) for one graph pass; these are not HTTP latencies. The
Singleton figure is a comparison point, not a measurement of the former design.
That design was safe
because `AuditService` read the request user on each call. Combined with
constructor injection, a Singleton default would keep the user (or lack of
one) at first resolution, so it is measured as a baseline only.

## Server-side caching

Inject `CacheFactory` (`getGlobalCache` / `createLocalCache`) and use `getOrSet`
for async data. Use `mode: 'shared'` only for shareable reference/lookup data
or approved low-PII lookups, `mode: 'memory'` for pod-local health checks, and
[session-scoped storage](other/docs/session-storage.md) for user-bound data
that must clear on logout. Pass `createTestCacheFactory()` in unit tests;
real-Redis integration tests are opt-in via `CACHE_TEST_REDIS_URL` (and
optionally `CACHE_TEST_REDIS_SENTINEL_PORT`).

See [caching.md](other/docs/caching.md) for layer boundaries and privacy rules,
and the [server caching skill](../.github/skills/server-caching/SKILL.md) for
implementation details.

## Pull request checklist

Follow the [root PR expectations and checklist](../CONTRIBUTING.md#pull-request-expectations).
For frontend changes, also:

- Check English and French flows.
- Check keyboard access, labels, errors, and focus behavior for UI changes.
- Run formatting, typechecking, linting, focused tests, and `pnpm --filter @cdcp-rcsd/frontend run build`.
- Build before running browser tests, and state which journeys were tested.
- Keep screenshots and reproduction steps free of applicant information.
- For new or changed server caches, use a finite size
  and a value-based key, and test cache hits and misses.

## Related documentation

- [README](README.md)
- [Application routes reference](other/docs/application-routes-reference.md)
- [Dependency injection](other/docs/dependency-injection.md)
- [Authentication](other/docs/authentication.md)
- [Testing RAOIDC locally through the Squid proxy](other/docs/raoidc-local-testing-with-squid-proxy.md)
- [Member eligibility](other/docs/member-eligibility-feature.md)
- [Document upload](other/docs/document-upload-feature.md)
- [Local observability](other/docs/observability.md)
- [Express conventions](other/docs/express.md)
