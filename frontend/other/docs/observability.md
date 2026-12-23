# Local observability

Local-only guide for collecting and exploring frontend logs, metrics, and
traces with OpenTelemetry.

## Architecture

The frontend sends OTLP/HTTP signals to Grafana Alloy on port `4318`.
Alloy routes them to:

- Loki for logs
- Prometheus for metrics
- Tempo for traces
- Grafana for exploration

The Compose stack starts observability services only. It does not start the
frontend.

## Start stack

Prerequisites: Podman and the frontend dependencies installed.

```sh
podman compose -f compose.otel-local.yaml up -d
```

Configure frontend `.env`:

```sh
OTEL_API_KEY=local
OTEL_LOGS_ENDPOINT=http://127.0.0.1:4318/v1/logs
OTEL_METRICS_ENDPOINT=http://127.0.0.1:4318/v1/metrics
OTEL_TRACES_ENDPOINT=http://127.0.0.1:4318/v1/traces
OTEL_USE_CONSOLE_EXPORTERS=false
```

`OTEL_API_KEY=local` satisfies local frontend authentication. Local Alloy does
not require authentication and ignores this development-only header.

Start the frontend separately:

```sh
pnpm run dev
```

Open Grafana at <http://localhost:3001>. New stacks use `admin` / `admin`.
Loki, Prometheus, and Tempo data sources are provisioned automatically.

## Manage stack

Named volumes preserve Alloy queue state, Grafana configuration, and backend
data across normal stop, restart, and container recreation.

```sh
# Stop containers; keep containers and volumes.
podman compose -f compose.otel-local.yaml stop

# Restart stopped containers.
podman compose -f compose.otel-local.yaml start

# Remove containers and network; keep named volumes.
podman compose -f compose.otel-local.yaml down

# Recreate containers while reusing existing volumes.
podman compose -f compose.otel-local.yaml up -d
```

Delete local telemetry data only when intentional:

```sh
podman compose -f compose.otel-local.yaml down -v
```

## Inspect and back up data

Compose may prefix volume names with the project directory. List actual names
before inspecting or exporting them:

```sh
podman volume ls
podman volume inspect <volume-name>
podman volume export <volume-name> --output <volume-name>.tar
```

Restore a volume after creating an empty volume with the same name:

```sh
podman volume create <volume-name>
podman volume import <volume-name> <volume-name>.tar
```

## Application instrumentation

### Route middleware spans

React Router middleware spans use `middleware {functionName}`, for example
`middleware authMiddleware`. Anonymous middleware uses
`middleware {routeId}[{index}]`, with a zero-based index that resets for each
request. Span names contain no request parameter values.

The existing route template, route ID, middleware name, and execution index
attributes remain available for filtering. Loader and action span names are
unchanged. Middleware durations include downstream middleware and handlers
awaited through `next()`, so overlapping bars are not separate sequential costs.

### Class method spans

Public instance methods in `app/.server/` use the existing
[`@Traced()` decorator](../../app/.server/observability/decorator/traced.ts).
Outbound HTTP calls use the specialized decorator described below.
The following helpers are deliberately untraced:

- Container lookups in `DefaultAppContainerProvider`.
- All DTO mappers under `domain/mappers/` and `web/mappers/`.
- Reference-data services for application years, client-friendly statuses,
  countries, document upload reasons, evidentiary document types, federal and
  provincial government insurance plans, GC and Sun Life communication methods,
  languages, letter types, marital statuses, provinces/territories/states, and
  record sources.
- Bearer-token resolution, build-info retrieval, Redis command wrappers, and
  `RedisStore`.
- CSRF token generation and validation, which handle token-bearing requests
  under the existing middleware span.
- In-memory `has`, `find`, `get`, `set`, `unset`, and `initialize` methods in
  `ExpressSession` and `NoopSession`. Their `save`, `destroy`, and `regenerate`
  lifecycle methods remain traced.
- Phone/email field selection in public and protected application-state resolvers.
  Their other methods remain traced because they localize values or coordinate
  address and dental-benefit lookups.
- All `Mock*Repository` methods.
- Repository metadata, `find*` methods that search a `listAll*` result, and
  health checks that only delegate or are unimplemented. Health checks that
  perform their own I/O, such as `DefaultVerificationCodeRepository.checkHealth`,
  remain traced.

These helpers do not create method spans. Any traced business service or repository
they call still runs under the active parent span. Mapping, lookup, localization,
memoization, logging, and error propagation are unchanged.

Logging and tracing internals, constructors, accessors, static methods, and private
or protected helpers also remain undecorated.

Span names use `ClassName.methodName`. The `code.function.name` attribute
identifies the same class and method. Arguments and return values are not
attached as attributes. The decorator records thrown or rejected errors as
exception events and sets the span status to error without replacing the error.
Exception messages and stacks retain the decorator's existing behavior.

Synchronous spans finish when the method returns. Asynchronous spans finish
when the returned promise settles. Method spans use the active OpenTelemetry
context, so repository spans nest under the active calling span even when an
untraced lookup service or mapper sits between them.

Existing memoization wraps the decorated method. Cache hits do not execute the
method and therefore do not create its span. Cached values, cache settings,
and method signatures are unchanged.

The [application tracing tests](../../__tests__/.server/observability/application-tracing.test.ts)
verify representative tracing boundaries, exported repository spans, the absence
of helper spans, retained session lifecycle spans, parent context, cache behavior,
and error propagation using real lookups, mappers, resolvers, and session wrappers
with mocked HTTP clients and session-store callbacks.

### Outbound HTTP dependency spans

`DefaultHttpClient.instrumentedFetch` uses
[`@TracedHttpRequest()`](../../app/.server/observability/decorator/traced-http-request.ts)
instead of the generic method decorator. Every call uses the same privacy-safe
defaults; no request flag is required. The fixed, code-defined `metricPrefix`
becomes the CLIENT span name. Never include request data in that name.

The span records only stable OpenTelemetry attributes:

| Attribute                   | Source and bound                                                                                 |
| --------------------------- | ------------------------------------------------------------------------------------------------ |
| `http.request.method`       | Uppercased method from options or a `Request`, default GET; unrecognized methods become `_OTHER` |
| `http.response.status_code` | Status from the returned response; absent when the call throws                                   |
| `error.type`                | HTTP status string for 4xx/5xx, an allowlisted operational code, or fixed `http_request_failed`  |

No URL, header, body, filename, token, raw exception message/stack, or arbitrary
request attribute is attached. The span starts before nested transport tracing
is suppressed, replacing the generic HTTP-client method and automatic transport
spans for these calls. Trace headers are injected with the configured propagator
before suppression, without mutating caller headers or consuming a request body.

The span duration includes retries and backoff. It records the final returned
response, not every attempt. A thrown request has no invented HTTP status,
including when retryable responses exhaust the policy. Existing status metrics,
retry diagnostics, proxy behavior, responses and thrown errors are unchanged.
HTTP 4xx/5xx mark this dependency span as failed; response parsing and business
classification remain the caller's responsibility.

This decorator emits no logs or completion events and does not sanitize errors
for callers. Callers must still sanitize raw transport errors before logging or
allowing a generic method decorator to record them.

For uploads, `logUploadAttempt` and `logFlowFinished` still own their respective
batch and flow completion events. Express `requestLoggerMiddleware` owns inbound
HTTP completion; the service still logs its handled technical failure once.

#### Outbound HTTP endpoint diagnostics

The span carries no URL, so `DefaultHttpClient` logs the endpoint it called as
ordinary diagnostics without an `EventName`:

| Message                                  | Severity | When                                                      |
| ---------------------------------------- | -------- | --------------------------------------------------------- |
| `Executing instrumented HTTP request`    | DEBUG    | Before every request                                      |
| `Retrying HTTP request`                  | WARN     | Before each scheduled retry attempt                       |
| `HTTP response returned an error status` | WARN     | Final 4xx or 5xx status not listed in `expectedStatuses`  |
| `HTTP request did not complete`          | WARN     | The request threw without an application retry `AppError` |
| `HTTP request retries exhausted`         | WARN     | The last attempt still matched a retry condition          |

These records carry `cdcp.operation.name`, `http.request.method`,
`server.address`, `server.port` (only when explicit), and `url.path`. The
`Retrying HTTP request` record carries `cdcp.operation.name`,
`cdcp.retry.count`, `cdcp.retry.limit`, and the retry trigger
(`http.response.status_code` for status-based retries or a bounded `error.type`
for transport-error retries). The remaining WARN records add
`http.response.status_code` or a bounded `error.type`; the retries-exhausted
record also adds `cdcp.retry.limit`. Credentials,
query strings, fragments, headers, and bodies are never logged. Client-record
keys in `url.path` are redacted by `UrlPathRedactor` in every log sink. WARN
does not decide the outcome; the caller still classifies and logs its handled
failure. Callers that treat a 4xx as a normal result pass it in the
`expectedStatuses` option of `instrumentedFetch`; those statuses log the TRACE
`HTTP response received` record instead of a WARN. Appeal upload eligibility
expects 404 (no client found), and EWDU upload and scan expect 400 (structured
rejection).

#### HTTP duration and retry metrics

In addition to per-prefix status counters, the application exports three
low-cardinality OpenTelemetry metrics (exported with `AggregationTemporality.DELTA`
to Dynatrace):

| Metric                              | Kind      | Unit | Bounded attributes                                                                                                                                     |
| ----------------------------------- | --------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `cdcp.http.client.request.duration` | Histogram | `s`  | `cdcp.operation.name`, `http.request.method`, `http.response.status_code` (when returned), `error.type` (unexpected 4xx/5xx or operational error code) |
| `cdcp.http.client.request.retries`  | Counter   | —    | `cdcp.operation.name`, `http.request.method`, `error.type` (retryable status or operational error code)                                                |
| `cdcp.http.server.route.duration`   | Histogram | `s`  | `cdcp.route.id`, `http.request.method`, `http.response.status_code`, `error.type` (5xx only)                                                           |

Both duration histograms use explicit second-scale bucket boundaries
`[0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10, 30]`.
Unrecognized HTTP methods normalize to `_OTHER`, and no raw URLs, IDs, headers,
or exception messages are attached.

`OpenIdAppIdentityClient.getAccessToken` retains an INTERNAL method span, including
cache hits. A cache miss creates discovery/token CLIENT children as needed:
`http.client.app-identity.discovery.gets` and
`http.client.app-identity.token.posts`. EWDU uses
`http.client.document-scan-api.spo-upload-document.posts` and
`http.client.document-scan-api.scan.posts`. Identity cache keys, credentials and
token values are not span attributes. The identity boundary sanitizes failures;
upload and scan exception causes currently need sanitization before logging.

The HTTP-client tests cover status boundaries, retry behavior, request preservation
and concurrent trace isolation. The ESM smoke tests exercise a real downstream
HTTP request with automatic instrumentation enabled, checking trace propagation
and the absence of duplicate client spans through console and OTLP export.
The Winston export test checks production JSON, development console, audit-file
and local OTLP output with synthetic credential, personal-data and payload
canaries. These local checks do not validate live Dynatrace/OneAgent ingestion
or deployed gateway policies.

### Application error correlation IDs

Error pages display the available public AppError details independently:
a nonblank `AppError.correlationId`, for example `AB-123456`, and an
`AppError.errorCode` when available. The error code is displayed even when the
correlation ID is missing or blank. The correlation ID is an application-error occurrence ID, not a trace ID,
request ID, applicant identifier, or error-code catalog entry. Do not ask a
user for stack traces, exception messages, tokens, or applicant information.
Ask for the displayed ID and approximate time of the failure.

Public and protected errors use the selected language. Bilingual fallback
pages show the same available details in both sections. Not-found pages use
the same independent field rules for their supplied error. Missing or blank
correlation IDs omit only the ID detail; no details are rendered when neither
field is available. Rendering and serialization never generate replacement IDs.

The existing `entry.server/handleError` diagnostic passes the original error
as the first argument to `log.error`, including for client errors. Native
`Error` messages and stacks reach the configured log sinks, so they must not
contain applicant information, tokens, or other sensitive values.
AppError diagnostics retain `correlationId` and the error code as structured
fields. `AppError` extends `Error`, so its message and stack are retained.
Aborted requests remain suppressed. Ordinary errors without an AppError ID
cannot be looked up by this occurrence ID.

### AppError code taxonomy

Error codes use `DOMAIN-SUBDOMAIN-NNNN`. The domain identifies the capability:
`API` for external API operations, `APP` for application state and submission,
`AUTH` for OIDC authentication, `PLT` for platform behavior, and `DEV` for
test-only failures. Subdomains identify the operation group; the four-digit
suffix is a stable allocation, not an HTTP status.

The shipped two-segment codes have been retired. Their replacements are:

| Retired code | Replacement                                                                                                 |
| ------------ | ----------------------------------------------------------------------------------------------------------- |
| `UNC-0000`   | Operation-specific `PLT-CTX` codes for request context failures; tests use `DEV-TEST-0001`.                 |
| `VAL-0001`   | Operation-specific `APP-SUBM` channel-validation codes.                                                     |
| `XAPI-0001`  | Removed; it had no production construction.                                                                 |
| `XAPI-0002`  | Operation-specific `API` codes for upstream 429 responses; local kill-switch refusals use `APP-SUBM` codes. |
| `XAPI-0003`  | `API-HTTP-0001` for retryable responses without body conditions.                                            |
| `XAPI-0004`  | `API-HTTP-0002` for retryable responses with a matched condition.                                           |
| `INST-0001`  | `PLT-INST-0001`.                                                                                            |
| `RTE-0001`   | `PLT-RTE-0001`.                                                                                             |
| `DEV-0001`   | `DEV-TEST-0001`.                                                                                            |

The SIN status lookup now uses `API-STATUS-0002`; the basic-info status lookup
uses `API-STATUS-0001`. Benefit services recognize upstream rate-limit codes
when handling failures. Historical log records keep their original code, so
queries spanning the migration must account for both old and replacement
values.

The current exception pipeline is not a general-purpose sanitizer: messages
and stacks can include downstream response content, and trace exception
events are not covered by the span-attribute redactors. Native `Error` causes
can also serialize as empty objects in production JSON logs. Treat exception
output as sensitive until these limitations are addressed.

Use the existing log store and select the frontend service and relevant time
window. A synthetic Loki example (adjust the existing service label as needed):

```logql
{service_name="canadian-dental-care-plan"} | json | correlationId="AB-123456"
```

For development text logs, search the exact ID. Production JSON logs can also
be inspected locally using synthetic data:

```sh
jq 'select(.label == "entry.server/handleError" and .correlationId == "AB-123456")' synthetic-logs.ndjson
```

Failing handler spans carry the error's `cdcp.correlation_id`. Request spans
carry the request correlation ID, which normally matches the error ID but can
differ when an `AppError` explicitly overrides it. A synthetic Tempo TraceQL
lookup is:

```traceql
{ span.cdcp.correlation_id = "AB-123456" }
```

Open the matching trace to inspect the request and loader/action/middleware
spans. The request span records the HTTP status but can remain `UNSET` for a
handled 5xx response; inspect the handler span's error status. Trace IDs remain
independently generated by the existing tracing pipeline; this feature adds no
headers, downstream propagation, browser telemetry, exporters, or infrastructure.
Sampling and retention can mean that a matching log exists without a retained trace.

React Router sanitizes thrown `Error` instances before sending production
document and data responses. The server-build adapter catches `AppError`s
thrown by route loaders, actions, and middleware, records the original exception
on the active handler span, and sends only `name`, `errorCode`, and
`correlationId` as route error data for 4xx/5xx statuses. Throw the `AppError`
directly; passing it to `data(error)` can expose its message as a string before
the boundary receives it. The original error remains available to `handleError`
without being serialized. The adapter preserves middleware names, loader
hydration metadata, other thrown values, and direct resource-route responses.
Errors outside these handlers, including render and deferred errors, continue
to use React Router's existing handling. Keep the real-router regression when
upgrading React Router.

Validation from the repository root:

```sh
pnpm test frontend/__tests__/.server/utils/app-error-boundary.test.ts frontend/__tests__/.server/domain/repositories/application-status-repository.test.ts frontend/__tests__/entry.server.test.ts frontend/__tests__/entry.server.browser.test.tsx
pnpm run check
pnpm run test:unit:coverage
pnpm --filter @cdcp-rcsd/frontend run build
pnpm --filter @cdcp-rcsd/frontend exec playwright test --project=error-correlation
```

The last command runs `pnpm run start` against the production build created by
the preceding command. Playwright starts and stops the server on the fixed port
`3100` and never reuses an existing server on that port. The suite uses the
status checker with the existing `status-check` mock: application code `999429`
makes `MockApplicationStatusRepository` throw the same `API-STATUS-0002` `AppError` as
an interop API 429, so the error passes through the real route, service,
correlation middleware, adapter, and `handleError`. hCaptcha is disabled
because it has no mock. The server's output, including the Winston JSON logs
checked by the diagnostic tests, is redirected to
`frontend/test-results/error-correlation-server.log`; check that file when
startup fails. Browser artifacts go to `frontend/test-results/error-correlation/`.
The suite uses the `StatusCheckerPage` page object and the
`e2e/fixtures/error-correlation.ts` fixture, which also scans the English and
French error pages with axe.

The root route, plain `Error`, 404, and resource-route cases are covered by the
real-router adapter tests, not this suite. The mock failure input is available
only where `ENABLED_MOCKS` includes `status-check`. The suite's local
OpenTelemetry SDK is disabled; automated span assertions use an in-memory
exporter with real React Router instrumentation. Live collector/store
verification requires the existing observability environment and is not
established by these tests.

The `dev` and `dbg` scripts preload `app/instrumentation/telemetry.server.ts`
with `--import`. The server build emits `build/server/telemetry.js`, which the
`preview` and `start` scripts and the production container preload with
`--import`. `app/instrumentation/telemetry.server.ts` registers the official
OpenTelemetry ESM loader hook (`@opentelemetry/instrumentation/hook.mjs`) using
`module.register()` from `node:module` with `import.meta.url` (rather than
passing `--experimental-loader` on the command line), and then dynamically
imports `app/instrumentation/telemetry-sdk.server.ts` with top-level
`await import(...)` so static ESM import hoisting cannot load modules before the
hook is active. Do not add static imports of instrumented libraries to
`telemetry.server.ts`, and do not start the server entry point directly: ESM
auto-instrumentation requires the hook to be registered and the SDK to start
before application dependencies are imported.

The loader uses Node's asynchronous ESM loader mechanism via `module.register()`,
which avoids the `--experimental-loader` `ExperimentalWarning`. Although Node.js
deprecates `module.register()` in favor of `module.registerHooks()`,
`@opentelemetry/instrumentation/hook.mjs` still requires `module.register()`.

See [Express conventions](express.md) for middleware naming rules that preserve
meaningful telemetry metadata and span names.

For OpenTelemetry ESM loader requirements, see the
[OpenTelemetry ESM support guidance](https://github.com/open-telemetry/opentelemetry-js/blob/main/doc/esm-support.md).

### Keep the preload self-contained

Modules in `app/instrumentation/` must not import runtime code from outside
that directory. Use only OpenTelemetry packages, Node.js built-ins, and other
modules in `app/instrumentation/`. Type-only imports (`import type`) are safe
because TypeScript removes them. If an instrumentation module needs a general
helper, such as a string comparison, copy it into
[`instrumentation-utils.ts`](../../app/instrumentation/instrumentation-utils.ts).
Do not import it from `app/utils/` or another application module.

OpenTelemetry auto-instrumentation hooks into target modules, such as `http`,
`express`, and `redis`, when they are first imported. The SDK must register its
instrumentations before those modules load. If an instrumentation module
imports an application helper, that helper's dependency chain can load a target
package before the SDK starts. The hook is missed, and that package stops
emitting telemetry without an error. As the
[OpenTelemetry troubleshooting guide](https://opentelemetry.io/blog/2022/troubleshooting-nodejs/#enable-before-require)
puts it:

> All instrumentations are designed such that you first need to enable them and
> only then require the instrumented package. A common mistake is to require
> packages before enabling the instrumentation libraries for them.

The guide's example shows the mistake:

```typescript
import { registerInstrumentations } from '@opentelemetry/instrumentation';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import http from 'http'; // ⇐ BAD - at this point instrumentation is not registered yet

registerInstrumentations({ instrumentations: [new HttpInstrumentation()] });
// your application code which uses http
```

An indirect import causes the same problem. In this example, `~/utils/string-utils`
could import a module that loads `http`, `express`, or another target package.
Do not import application helpers from an instrumentation module:

```typescript
// BAD: loads application code before the SDK starts.
import { fastCaseInsensitiveEqual } from '~/utils/string-utils';
```

Import the instrumentation-local copy instead:

```typescript
// GOOD: stays inside app/instrumentation/.
import { fastCaseInsensitiveEqual } from '~/instrumentation/instrumentation-utils';
```

The [ESM instrumentation test](../../__tests__/instrumentation/telemetry-esm.server.test.ts)
starts a real server with the preload. It checks that HTTP and Express spans are
still emitted.

### Trace export

OTLP trace export uses `BatchSpanProcessor` to send completed spans in batches
instead of one HTTP request per span. The existing query, URL-path, and attribute
redactors run before spans enter the export queue. Console trace export keeps
`SimpleSpanProcessor` so local spans appear as soon as they end.

Batching uses the OpenTelemetry SDK defaults. Standard `OTEL_BSP_*` environment
variables control the export interval, queue size, batch size, and export timeout.
The existing SDK shutdown hook flushes pending spans on Node's `beforeExit` event.
Abrupt process termination does not guarantee delivery of queued spans.

The [ESM instrumentation test](../../__tests__/instrumentation/telemetry-esm.server.test.ts)
captures the real OTLP requests with a loopback collector. It verifies that the
smoke scenario arrives in one export request at shutdown, retains redaction and
incoming trace context, and contains no spans for the export endpoint.

OpenTelemetry's exporter suppresses its own tracing. This does not establish
whether Dynatrace OneAgent independently records the transport calls. If OTLP
requests still appear in live traces, inspect OneAgent's outbound-request
capture configuration for the exporter endpoints. Batching reduces export
requests but does not itself configure OneAgent exclusions. Avoid excluding
application dependency calls that happen to use the same host.

### Router instrumentation is disabled

Express 5 dispatches through the `router` package, so the default
`@opentelemetry/instrumentation-router` wraps the same layers that
`@opentelemetry/instrumentation-express` already wrapped. Every middleware then
gets an extra `middleware - patched` span, and request handlers are recorded
twice. The SDK disables router instrumentation, even when
`OTEL_NODE_ENABLED_INSTRUMENTATIONS` lists it, and keeps the Express spans. The
ESM instrumentation test verifies that no router spans are exported. Revisit
this setting when
[opentelemetry-js-contrib#3881](https://github.com/open-telemetry/opentelemetry-js-contrib/issues/3881)
is fixed.

## Winston log export

The frontend runtime includes `@opentelemetry/winston-transport`. Winston
auto-instrumentation needs this package to attach its OpenTelemetry transport
when `OTEL_LOGS_ENDPOINT` enables log sending. Do not add a second transport
manually, because the instrumentation attaches it when Winston is configured.

The [Winston export test](../../__tests__/instrumentation/winston-export.server.test.ts)
starts the application preload, observes native records at the exporter boundary,
and captures actual OTLP output with a loopback collector. It verifies native
event names, timestamps, typed fields, severity numbers and source labels without
adding a protobuf decoder dependency. It also checks
serialized console and temporary audit-file output. This local coverage does not
establish live collector or storage policies.

Enabling export also enables export of existing log calls. The current log
redactors do not sanitize string bodies. Keep sensitive data out of messages
and metadata, and complete the planned caller migration and sink canary tests
before treating logging as privacy-safe.

### Backend URL paths

[`UrlPathRedactor`](../../app/instrumentation/url-path-redactor.ts) removes the
key-bearing suffix of `esdc_clients(...)` paths under
`/dental-care/appeal-upload-eligible/pp/v1` and
`/dental-care/doc-metadata/pp/v1`. The suffix becomes `esdc_clients([REDACTED])`,
including any navigation or action after the key. This avoids parsing
untrusted OData key delimiters. Application pathnames and collection paths
remain unchanged in spans.

The rule covers `url.full`, `url.path`, `http.url`, `http.target`, and
`react_router.url`, including string arrays, in Winston output and OpenTelemetry
logs and spans. Backend client identifiers are redacted; approved application
request paths are retained in the canonical HTTP completion event. Query
parameters are handled separately by the query-parameter redactors. The
approved `cdcp.application.confirmation_code` field is unaffected. String
messages, arbitrary metadata keys, span names, and exception details are not
inspected; callers must still omit sensitive values.

The Winston export and ESM instrumentation tests exercise synthetic client
numbers, email-shaped values, and token markers through console logs, local
OTLP log export, and auto-instrumented HTTP/Undici spans through both console
and local OTLP trace export. They do not
verify live collectors or backends.

### Custom log attribute conventions

[`log-attributes.ts`](../../app/.server/logging/log-attributes.ts) is the
canonical registry for application-owned `cdcp.*` log attributes. Each
`ATTR_CDCP_*` export documents its wire name, value type, meaning, units or
allowed source domain, and relevant privacy restrictions. These attributes
reach the configured console and OpenTelemetry log sinks; they do not
authorize new destinations or broader retention/access.

Use the official `@opentelemetry/semantic-conventions` constants for standard
attributes and named imports from the registry for custom keys:

```typescript
import { ATTR_CDCP_CLIENT_ID } from '~/.server/logging/log-attributes';

log.debug('Home address is missing required fields; omitting home address from response', {
  [ATTR_CDCP_CLIENT_ID]: clientId,
});
```

Keep metadata objects fresh at each call. The registry names fields; it does
not validate, truncate, mask or sanitize their values. Apply privacy controls
before logging. Opaque identifiers and masked confirmation codes remain
linkable protected data, not anonymous values.

Before adding an attribute, check for an applicable standard convention,
then document its purpose, source domain, type, units, privacy admission and
destinations in the registry. Never add personal fields merely because the
key has a constant. Treat wire-name or meaning changes as consumer-facing
schema changes. Existing raw-string assertions intentionally verify exported
wire names independently of the registry.

`cdcp.http.request.completed` is an event-name **value**, not an attribute
key, and stays separate. This registry does not change event ownership,
OpenTelemetry severity mapping, or audit record schemas/delivery. It belongs
to server application logging, not the self-contained telemetry preload.

`createRequestLoggerMiddleware` owns the canonical completion event and retains
the application `request.path` without its query string. It uses
Winston `http` for final HTTP 1xx-4xx responses, which exports as
`SeverityNumber.DEBUG4` (8), below ordinary INFO (9). Winston's `http` priority
also sits below `info`, so production `LOG_LEVEL=info` drops these
completions before console or OpenTelemetry delivery. Use `LOG_LEVEL=http`,
`debug` or `trace` to include them during a scoped investigation.

Inbound 4xx responses are expected client outcomes, such as form validation
errors returned by actions, so they share the `http` level and keep
`error.type` set to the status code. Inbound 5xx remains ERROR (17) and is
retained at INFO. Incomplete responses keep `error.type=http_response_incomplete`
and the same event name, but use the message `HTTP response incomplete` and
log at `http` because they usually mean the client disconnected, for
example by navigating away during an asset download (Traefik records 499).
Server-side stream and handler failures are logged at ERROR by the layer that
handles them, so the completion event does not duplicate them. Audit and ordinary application INFO
records remain severity 9. This filtering does not change request handling,
metrics, spans or completion ownership.

React Router's `handleError` logs recognized 4xx route errors at DEBUG.
This includes POST requests to routes without an action, which return 405.
The request completion event logs it at `http`, so production `LOG_LEVEL=info`
drops the rejection without a duplicate ERROR diagnostic. Route errors with 5xx status and
unclassified errors remain at ERROR. Aborted requests remain excluded from
the error hook. Its request failure counter and log attributes are unchanged.

### Audit records

`DefaultAuditService.createAudit` emits `cdcp.audit.recorded` when an internal
audit call occurs. It records the audit fact, not the outcome of the associated
business operation. The fixed body is `Audit event recorded`; the source label
is `audit`, normalized to INFO (9). The SDK supplies the native occurrence and
observed timestamps.

The bounded schema admits:

- `cdcp.audit.event_id`: a code-defined action identifier from
  [audit-event-ids.ts](../../app/.server/audit/audit-event-ids.ts), at most 128
  lowercase ASCII letters, digits, dots or hyphens, beginning with a letter.
  TypeScript callers use `AUDIT_EVENT_*` constants; runtime validation checks
  the identifier's syntax, not membership in the constants module.
- `cdcp.user.id`: the existing approved opaque actor identifier. The service
  receives the optional `TYPES.AuthUser` request user in its constructor; the
  Transient container reads it from request context when the service graph is
  built. Only `auth.session-created`, `auth.session-destroyed`, and
  `auth.backchannel-logout` accept a caller-supplied token subject as
  `auditDetails.userId`; it takes precedence over the injected user.
  Without a supplied subject or request user, the actor is `anonymous`.
  An identifier that fails the format check below is omitted with a fixed diagnostic.
- `cdcp.letter.id`: the existing approved opaque letter identifier, only for
  `letters.pdf.get`.
- `cdcp.application.id`: the approved opaque application flow UUID (also sent
  as `Idempotency-Key` to PP), only for `application-submit.confirmed`,
  `protected-application-submit.confirmed`,
  `benefit-renewal-submit.confirmed`, and
  `protected-renewal-submit.confirmed`.
- `cdcp.application.confirmation_code`: the PP confirmation code, only for the
  four confirmation events above. `DefaultAuditService` validates that the raw
  code is numeric/hyphenated and not nine digits, then masks it centrally with
  `maskApplicationConfirmationCode` before emission.

Actor and letter identifiers are at most 255 ASCII letters, digits, dots,
underscores, colons or hyphens. Application IDs must be valid UUIDs.
Confirmation codes must be 1 to 64 digits or hyphens containing at least one
digit and not nine digits. Government-number-shaped values are rejected.
These fields remain linkable protected data; the format check does not
authorize new identifier sources, destinations, retention or access.
Arbitrary `AuditDetails` fields, whole objects, accessors and proxies are not
serialized. Rejected metadata produces a fixed diagnostic without its keys or
values; the admitted audit fact is still emitted.

OpenTelemetry receives a native `EventName`. Console and file JSON retain
`otel.event.name` as the non-OTLP fallback. The old `%j` message and nested
`details` payload are not emitted. Consumers should query the documented flat
fields rather than expecting interpolation or arbitrary metadata.

Audit priority bypasses ordinary Winston thresholds, including `LOG_LEVEL=error`
and `LOG_LEVEL=audit`, and is independent of trace sampling. Persistent output
still follows `AUDIT_LOG_ENABLED`. Audit files retain the transport's default
permissions, subject to the process umask. Deployment configuration must allow
Fluentd to read them while enforcing approved access, integrity and retention
policies. The local sink test verifies
delivery to file, console and OTLP with ordinary diagnostics filtered out and
trace sampling disabled, including an audit attributed to the request user
and authentication audits attributed to the supplied ID token subject. The
test also checks that rejected subjects and caller-supplied actors on other
events never reach any sink.

Ordinary diagnostics that carry `cdcp.user.id` read it with
`userLogAttributes()` from `app/.server/logging/user-log-attributes.ts`, which
omits the field without an authenticated request user. Service DTOs and
parameters do not carry a user identifier for auditing or logging.

### Application confirmation codes

After Power Platform returns a confirmation code, the public and protected
application and renewal services record a confirmation audit event through
`AuditService` (`application-submit.confirmed`,
`protected-application-submit.confirmed`,
`benefit-renewal-submit.confirmed`, or `protected-renewal-submit.confirmed`)
with `cdcp.application.id` and `cdcp.application.confirmation_code`, in
addition to the pre-submission `*.post` audit event. The code returned to the
applicant is unchanged.

`maskApplicationConfirmationCode` masks all digits except at most the last five
digits, enforcing at least half of all digits masked (for example,
`2476124092174` becomes `********92174` and `12345678` becomes `****5678`).
Codes with fewer than six digits have all their digits masked.

Search audit logs using `cdcp.application.id` for exact correlation or the
trailing visible digits of `cdcp.application.confirmation_code` (for example,
`********92174`) combined with time range or event ID. Partial masking is not
anonymization: suffixes remain linkable and may match multiple submissions. The
masked digits cannot be recovered from this field. The Winston sink test
verifies the masked value and `cdcp.application.id` in the audit file, console,
and local OTLP output and checks that the original code is absent.

### Operational diagnostics

Audit startup includes the configured file path/pattern in
`cdcp.log.audit_file_path`; this is a startup diagnostic, not an audit record.
Memory-session expiry checks include `cdcp.session.expires_at`, an ISO timestamp
or null when no expiry is set.

Redis and telemetry startup/shutdown failures use the shared
`operationalErrorType` classifier. Verified `Error.isError` values report their
prototype constructor's class name, including custom subclasses. Names must be
identifier-shaped ASCII strings of at most 128 characters; unavailable or
unsupported names fall back to `Error`. Instance overrides of `name` and
`constructor` are ignored, and getters are not invoked. Proxied prototypes and
constructors are rejected without invoking their traps.
Non-errors use OpenTelemetry's `ERROR_TYPE_VALUE_OTHER` (`_OTHER`).
Generic `Error` instances remain `Error`, even when they carry an OS error code;
Redis protocol replies report their class rather than parsing message prefixes.
`cdcp.error.code` separately preserves allowlisted system codes for connection,
DNS, permission, missing-file and TLS-certificate failures. Unknown codes are
omitted. Its constant is defined in the self-contained instrumentation registry
and re-exported by the application registry.
Constructor names are diagnostic hints, not trusted identity: build tools can
rename them, and identifier-shaped names can still be application-controlled.
Do not dynamically generate class names from personal data or secrets.
Operation context stays in the fixed log message. Exception messages,
stacks, arbitrary error codes and causes are never emitted by these diagnostics.
Bootstrap output remains on console to avoid loading application dependencies
before instrumentation; it is not routed through the application logger.

## Span attribute redaction

The telemetry preload wraps its exporting span processor with
[`RedactQueryParamsSpanProcessor`](../../app/instrumentation/redact-query-params-span-processor.ts)
and
[`RedactAttributesSpanProcessor`](../../app/instrumentation/redact-attributes-span-processor.ts).
Both sanitize copies of span attributes before forwarding them downstream.
They preserve span metadata and forward lifecycle calls, including flush and shutdown.
An additional `RedactAttributesSpanProcessor` applies `UrlPathRedactor` before
export, including when console trace export is enabled.

Query redaction replaces parameter values in `url.full`, `http.url`,
`http.target`, `url.query`, and `react_router.url`. By default it hides every
parameter except the names in `SAFE_QUERY_PARAMETER_NAMES`, so a parameter added
to the app stays hidden until someone reviews it and adds it to that list. It
preserves paths, parameter names, safe parameters, duplicate parameters, and URL
fragments.
Redaction uses `URLSearchParams`, so a redacted query string uses its encoding,
including `%5BREDACTED%5D` for `[REDACTED]`. Other attributes are not inspected.

The rules live in two redactors that the span and log record processors share:
[`QueryParamsRedactor`](../../app/instrumentation/query-params-redactor.ts)
and
[`AttributeRedactor`](../../app/instrumentation/attribute-redactor.ts).
Each processor takes a redactor instance, and the preload creates one of each
for both signals. Pass options to the redactor constructor.

`QueryParamsRedactor` accepts these options:

- `attributeKeys` lists the attributes to inspect. It defaults to `url.full`,
  `http.url`, `http.target`, `url.query`, and `react_router.url`, the full
  request URL that the app's React Router spans record. Each value must be an absolute
  URL, a slash-prefixed path, or a query string with an optional leading `?`.
  Values that are none of these are parsed as a query string. Values without a
  query are left unchanged.
- `parameterNames` lists the decoded parameter names whose values are
  replaced. It defaults to a predicate that matches every name not in
  `SAFE_QUERY_PARAMETER_NAMES`. That set lists the names the app sends or
  receives that carry no personal data or secrets, such as `lang`, `locale`,
  `scope`, and the OData `$select`, `$expand`, and `$orderby`. The OData values
  are constant field lists, and nested `$filter` clauses in `$expand` compare
  only status codes and hard-coded IDs. If a query puts personal data in one of
  these parameters, remove the name from the set. OIDC values such as `code`,
  `state`, and `nonce`, `$filter`, identifiers, and address lookups are
  redacted. Names are compared exactly, so `LANG` is redacted. To allow
  another name, pass
  `(name) => !SAFE_QUERY_PARAMETER_NAMES.has(name) && name !== 'page'`. An empty
  list redacts nothing.
- `replacement` replaces `[REDACTED]`. It can be a string or a callback that
  receives the decoded parameter name as `key` and its decoded value as `value`.
  Replacements are encoded as parameter values, so they cannot add parameters.

Entries in both lists are strings, regular expressions, or predicates. Strings
match ignoring case and accents. Regular expressions follow their own flags; the
`g` and `y` flags are ignored. A predicate is a function that receives the
attribute key or parameter name and returns `true` to redact it. Predicates see
names only, never values.

Strings are checked first, then regular expressions, then predicates. Each
regular expression and predicate runs against every name that no earlier entry
matched, so prefer anchored expressions such as `/^id_token$/i` and keep
predicates cheap. Attribute-key results are cached, so a predicate in
`attributeKeys` must return the same result for the same key. Parameter names
are not cached, so a predicate in `parameterNames` runs for every parameter.

For example, this redactor hides authorization codes, states, any parameter
ending in `token`, and long parameters prefixed with `x-`, in the default
attributes and in any attribute under `redirect.`:

```typescript
const queryParamsRedactor = new QueryParamsRedactor({
  attributeKeys: [...DEFAULT_REDACT_QUERY_PARAMS_OPTIONS.attributeKeys, /^redirect\./],
  parameterNames: ['code', 'state', /token$/i, (name) => name.startsWith('x-') && name.length > 32],
});
```

`AttributeRedactor` replaces the whole value of each attribute whose key
matches `attributeKeys`, whatever the value's type. It never reads attribute
values, so it does not look for personal data in attributes it is not told
about. Name sensitive attributes explicitly instead of recording them under
generic keys such as `message`.

`AttributeRedactor` accepts these options:

- `attributeKeys` lists the attributes to redact, as strings or regular
  expressions matched as described above. The defaults match `db.statement`,
  `db.query.text`, `http.request.body`, and `user.email`, plus keys containing
  `password`, `secret`, `token`, `apikey`, `api_key`, `api-key`, `authorization`,
  `credential`, `ssn`, `credit_card`, `credit-card`, or `cookie`, ignoring case.
  A `sin` key component is also matched. Client IP attributes such as
  `client.address` are kept for monitoring; add them to `attributeKeys` to
  redact them. Pass an empty list to disable attribute redaction.
- `replacement` replaces `[REDACTED]`. It can be a string, including an empty
  string, or a callback that receives `{ key, value }` with the original
  attribute value. Non-string values are passed without stringification.

Both redactor modules export their `DEFAULT_REDACT_*_OPTIONS` objects for callers
that want to extend a default list rather than replace it.

The redactors include these performance features:

- `QueryParamsRedactor` caches whether each attribute key matches its
  `attributeKeys`. It does not cache parameter names, which come from requests.
- `AttributeRedactor` caches the same decision for its `attributeKeys`.
- Both caches hold up to 1,000 keys and are cleared when full, so attacker-chosen
  keys cannot grow them without bound. Replacement callbacks still run on every
  redaction.

For example, this pipeline redacts only the `token` query parameter and adds
`customer.id` to the default attribute keys:

```typescript
const queryParamsRedactor = new QueryParamsRedactor({ parameterNames: ['token'] });
const attributeRedactor = new AttributeRedactor({
  attributeKeys: [...DEFAULT_REDACT_ATTRIBUTES_OPTIONS.attributeKeys, 'customer.id'],
});
const processor = new RedactQueryParamsSpanProcessor(new RedactAttributesSpanProcessor(exportingProcessor, attributeRedactor), queryParamsRedactor);
```

These processors sanitize span attributes only. Span names, status descriptions,
event and link attributes, resource attributes, metrics, and URL fragments are
outside their scope. Do not record sensitive data in those fields.

## Log record redaction

When log export is enabled, the preload lists
[`RedactQueryParamsLogRecordProcessor`](../../app/instrumentation/redact-query-params-log-record-processor.ts)
and
[`RedactAttributesLogRecordProcessor`](../../app/instrumentation/redact-attributes-log-record-processor.ts)
before the batch exporting processor, using the same redactors as spans.

Query redaction applies to log record attributes and top-level map-body
entries whose keys match `attributeKeys`. It does not scan string bodies or
other attributes, so do not log URLs with sensitive query parameters in
message text.

Attribute redaction applies to log record attributes and to the top-level keys
of a map body that match `attributeKeys`. String bodies and nested map values
are not inspected, so do not put sensitive data in log message text.

Log redaction uses flat list entries, unlike span redaction. The logs SDK passes
the same mutable record to each processor in order and makes it read-only only
after every processor has run, so these processors edit the record in place.
Keep them before any processor that exports or buffers records.

```typescript
logRecordProcessors: [
  new RedactQueryParamsLogRecordProcessor(queryParamsRedactor),
  new RedactAttributesLogRecordProcessor(attributeRedactor),
  exportingProcessor,
],
```

## Dynatrace Classic dashboards

The production public dashboard JSON and its paired Dynatrace Classic log
processing rule and log metrics are tracked under
[`frontend/other/dynatrace/`](../dynatrace/README.md). Keep those definitions in
sync when changing route IDs, `instrumentedFetch` metric prefixes, or
`cdcp.document_upload.*` structured log fields.
