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

The Tailwind stylesheet imports `tw-animate-css` for enter and exit animations.
Use `animation-duration-*` for animation timing and Tailwind's `duration-*` for
transition timing. The package's animation fallback to `duration-*` is deprecated.

Dialog and dropdown animations follow the shadcn New York v4 Radix components,
with the dialog's measured 150ms timing preserved. Tooltips retain delayed-open
fade and zoom without adding instant-open or exit animations.

## Naming and API methods

Use clear, domain-specific names. Keep method names consistent across services
and repositories:

- `get`: retrieve an expected result; throw or handle missing data according to the use case
- `find`: search when no result is valid; return `null`, `undefined`, or an empty collection as documented
- `list`: retrieve a collection
- `create`: create and persist an entity
- `update`: update an existing entity
- `delete`: remove an entity

Prefer precise TypeScript return types, readonly data where practical, and
explicit error behavior. Keep asynchronous service and repository operations
consistent with surrounding code. Add domain-specific methods when standard
CRUD names do not express intent clearly.

## Tests

Add or update focused tests with behavior changes. Keep Vitest unit tests in
`__tests__/` and Playwright end-to-end tests in `e2e/`.

The frontend `node` and `jsdom` projects also participate in the root
`pnpm test` command. Use Playwright for end-to-end tests.

The [shared test setup](__tests__/setup-test-env.ts) loads the
[`@Traced()` manual mock](app/.server/observability/decorator/__mocks__/index.ts)
by default. It returns a no-op decorator, so ordinary unit tests do not create
method spans. Tests that verify tracing use
`vi.unmock(import('~/.server/observability/decorator'))` to restore the real
implementation.

For bug fixes, add a regression test that reproduces the failure and confirms
the corrected behavior.

Run a focused test while developing:

```sh
pnpm test frontend/__tests__/path/to/test.ts
```

Use `pnpm run test:unit frontend/__tests__/path/to/test.ts` to watch
that test during development. Unit-test scripts live at the repository root.
Use `pnpm test --project frontend` for frontend tests only.

Run the normal pull request checks before submitting:

```sh
pnpm run check
pnpm run test:unit:coverage
pnpm --filter @cdcp-rcsd/frontend run build
```

Run `typecheck` before `lint` or `lint:fix` to generate the route types needed
by type-aware Oxlint. The `pnpm --filter @cdcp-rcsd/frontend run check` command handles those two
checks in order, without formatting. Formatting scripts live at the root;
use `pnpm run format:check` or `pnpm run format:write`.

Run browser tests against a fresh production build:

```sh
pnpm --filter @cdcp-rcsd/frontend run build
pnpm --filter @cdcp-rcsd/frontend run test:e2e
```

Install the Playwright browser when needed:

```sh
pnpm --filter @cdcp-rcsd/frontend run test:e2e:install
```

## Dates and clocks

Initialize `temporal-polyfill/global` only in the client entrypoint, not in
consumers. Node.js 26 provides native Temporal for SSR, Express, OpenTelemetry,
and Playwright.
Use the global `Temporal` namespace so Vitest can replace its clock with
`vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z') })`.
The shared test setup restores real timers after each test. Named Temporal
imports retain their original clock when Vitest replaces the global namespace.

Use `Temporal.PlainDate` for birthdates and calendar calculations, and
`Temporal.Instant` for timestamps. Business-date calculations use UTC.
Apply explicit display timezones only to instants, never to birthdates.
Keep API, session, and loader values as strings or numbers. Serialize timestamps
with `instant.toString()` using Temporal's default precision.
Use `overflow: 'reject'` when constructing calendar dates from form fields.
The date validators return `{ valid: true, date }` or `{ valid: false, error }`.
Check `valid` and reuse `date` instead of validating and parsing separately.

## Localization

User-facing content must exist in both English and French. Keep translation
keys consistent between locale files. Use the existing i18next helpers and
components instead of embedding user-facing strings in route modules.

Define context variants used by the application explicitly in both locales.

When adding a localized route:

- add both language paths in the route definition
- add both locale translations
- preload the required namespace through the existing route handle pattern
- verify language switching and localized document metadata

## External services and mocks

Local development uses values from `.env`. Playwright configures mock values in
`playwright.config.ts`. `ENABLED_FEATURES` controls optional journeys.
`ENABLED_MOCKS` controls mocked external services other than document upload.
`INTEROP_DOCUMENT_UPLOAD_PROVIDER` selects the document upload provider.

Use mocks for local tests. Do not call real government or partner services from
unit tests. Keep API endpoints, subscription keys, JWT keys, and other secrets
in environment configuration.

## Audit and user attribution

Use the `AUDIT_EVENT_*` constants in
[audit-event-ids.ts](app/.server/audit/audit-event-ids.ts) for audit calls.
Add new action IDs there and keep existing values stable: they are emitted as
`cdcp.audit.event_id`, not as the OpenTelemetry event name.

`AuditService.createAudit` resolves the actor from the authenticated request
user; `anonymous` is recorded when there is no user. The authentication route
is the exception: `auth.session-created` and `auth.session-destroyed` supply
the ID token subject in `auditDetails.userId`, even when complete user context
is unavailable. Do not add `userId` to other audit calls, service DTOs, or
method parameters to attribute audits or logs. When a backend contract needs
a user ID, resolve it at the caller with `getUser()` and pass it to the
service. Use `userLogAttributes()` for the `cdcp.user.id` log attribute. See the
[audit records documentation](other/docs/observability.md#audit-records).

## Server-side caching

Inject `CacheFactory` from `app/.server/caching/cache-factory.ts` into
injectable classes. Use `getGlobalCache` for shared named caches and
`createLocalCache` for isolated in-process caches. Use `getOrSet` from
`app/.server/caching/cache.ts` for asynchronous data. Each static uppercase
cache name gets an independent BentoCache memory LRU. Global cache consumers
use the application-owned `GlobalCache` type, not BentoCache provider types.
Names, namespace segments and keys are normalized using Effect
`String.configCase` at the cache boundary;
already-canonical identifiers remain stable. Pass a finite `maxItems`;
use `1` for a single list/success marker and the service's `*_CACHE_MAX_SIZE`
setting for keyed caches. Sub-namespaces share their parent's capacity; use a
different cache name when a scenario needs a different capacity.

- Choose `mode: 'memory'` for per-pod health checks, with their short TTL and
  no grace. Cache a success marker rather than `undefined`; failures must
  remain observable and retriable.
- Choose `mode: 'shared'` for shareable API data. On first use, the cache reuses
  the application Redis singleton if it exists; it never initializes Redis.
  Without that singleton, it remains memory-only. Each Redis-enabled pod keeps
  its own bounded L1; Redis provides shared L2 and Pub/Sub invalidation.
  Subscription readiness is awaited, missed invalidations are handled by
  clearing L1 after fresh subscription acknowledgements, and failed recovery
  retries with bounded backoff. Cache ownership is shared across the Express and
  SSR bundles so shutdown closes all cache-owned connections.
- The prefix derives from the existing `OTEL_SERVICE_NAME`, `OTEL_ENVIRONMENT`
  and `BUILD_VERSION` environment variables. All replicas of one deployment and
  image share it; another environment or application version gets a separate
  namespace. Never use a per-pod instance ID. This version-scoped prefix is for
  cache data only: session keys use the stable `SESSION_KEY_PREFIX` and must not
  include `BUILD_VERSION`. Any future Keyv-to-BentoCache session migration must
  preserve the existing namespace. If a session data-shape change needs
  incompatible handling, whether to migrate sessions or deploy offline is an
  explicit release decision for maintainers, not an automatic key-version
  change. Redis must allow Pub/Sub and the cache commands.
- Keep TTL and optional grace at the call site. Do not enable stale results
  by default for health or eligibility. Redis failures after initialization
  are logged by BentoCache and fall back to L1/API reads. Cache
  connection and subscription initialization each have a five-second deadline;
  failures propagate and are retriable. Per-process cold-miss
  locks deduplicate concurrent calls within a pod, not across pods.
- Cache JSON-compatible DTOs only. Reconstruct Maps and Effect Options after
  retrieval, and never serialize validator instances. Normalize inputs and use
  `cacheKey` for request-dependent keys; it hashes the original JSON tuple
  before case normalization to preserve case-sensitive identifiers and avoid
  ambiguous concatenation or raw identifiers in Redis keys. Hashing is not
  anonymization, and eligibility payloads still require protected Redis access
  and bounded retention.
- Keep audits, metrics and other access side effects outside factories so
  they run on cache hits. The shared wrapper restores original factory errors;
  the logger forwards diagnostics without request-dependent keys, payloads or
  raw errors.
  BentoCache event diagnostics distinguish local, memory-only and configured
  two-layer caches, with TRACE hit/miss and bus action messages and DEBUG
  write, deletion, expiration, clear and stale-hit messages. They include
  allowlisted code-defined store names and the hit's grace status; unlisted
  stores are replaced with a placeholder. In development only, the approved
  static keys `ALL`, `ALL_STATUSES` and `HEALTHY` are shown. All other keys,
  including hashes, are redacted in every environment; values and arbitrary bus
  payloads are never logged. Review new store names and static keys before
  adding them to the logging allowlists. Redundant low-level BentoCache DEBUG
  operations (method calls, layer hits/misses and item storage) are omitted.
  Routine factory-start and factory-success diagnostics use TRACE;
  factory failures retain WARN.
  Application cache-event outcomes retain DEBUG. Scope does not identify
  the hit layer or guarantee a remote write. If diagnostic logging fails, it
  reports one fixed error per cache and falls back to a fixed process warning
  if the logger is unavailable.
- Use `createLocalCache` from `app/.server/caching/local-cache.ts` for bounded
  isolated memory-only BentoCache stores for computations and class instances.
  It disables serialization to retain object identity and never adds Redis.
  Its methods are asynchronous, just like the native BentoCache API; await
  build-info, application-year and validator-factory consumers. An omitted TTL
  keeps entries until eviction, while zero TTL bypasses caching.

Test actual hits, misses, expiry, failures and serialization, rather than mocking
the caching library. For service tests, pass an isolated
`createTestCacheFactory()` from
`__tests__/.server/caching/fixtures/test-cache-factory.ts`; each factory owns
its own memory-only registry and should be closed after the test. The optional
real-Redis regression uses two independent Node processes to check L2 reuse,
peer invalidation, reconnects, expiry and privacy. Start a task-only Redis
instance bound to loopback, then run:

```sh
CACHE_TEST_REDIS_URL=redis://127.0.0.1:6379 pnpm test frontend/__tests__/.server/caching
```

Set `CACHE_TEST_REDIS_SENTINEL_PORT` as well to repeat the same checks through a
loopback Sentinel monitoring that Redis instance under the name `cdcp-cache-test`.

It is explicitly skipped without `CACHE_TEST_REDIS_URL`. Stop the test-only
Redis instance afterwards. See the
[server caching skill](../.github/skills/server-caching/SKILL.md) for the workflow.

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
- [Authentication](other/docs/Authentication.md)
- [Testing RAOIDC locally through the Squid proxy](other/docs/raoidc-local-testing-with-squid-proxy.md)
- [Member eligibility](other/docs/member-eligibility-feature.md)
- [Document upload](other/docs/document-upload-feature.md)
- [Local observability](other/docs/observability.md)
- [Express conventions](other/docs/express.md)
