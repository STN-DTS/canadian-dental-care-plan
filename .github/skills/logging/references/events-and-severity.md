# Log records, events, and severity

## Log records vs. event records

OpenTelemetry uses one `LogRecord` data model. A record with a non-empty native
`EventName` is an `EventRecord` traveling through the same logs pipeline.

- **Ordinary diagnostics:** Omit `EventName`. Carry approved structured
  attributes, severity, timestamps, and trace context. Neither structured fields
  nor a category attribute makes a diagnostic an event record.
- **Event records:** Use for named checkpoints, state changes, audit facts, and
  completion outcomes with a stable `EventName`, occurrence `Timestamp`,
  documented schema, and default severity number. Reuse a standard OTel event
  name only when semantics and schema match; otherwise use a documented
  application namespace (for example `cdcp.*`).
- **Spans vs. logs:** Use spans for operation duration and boundaries; a
  completion event is a point-in-time outcome checkpoint, not a span replacement.

## Logical fields and bridge mapping

- `Timestamp`: occurrence time (required for events); let the SDK set
  `ObservedTimestamp`.
- `EventName`: omitted on diagnostics; required, stable, low-cardinality on
  events (no IDs). Never emit deprecated `event.name` or `error.message`.
- `Body`: fixed human-readable message; approved dynamic values belong in
  attributes. Do not use Winston splat interpolation or JSON embedded in prose.
- `SeverityNumber` / `SeverityText`: normalized number from the table below plus
  the preserved actual source label.
- `Resource` / `InstrumentationScope`: set `service.name`, `service.version`,
  and `deployment.environment.name` once at the boundary; scope is a stable
  component name.
- `TraceId` / `SpanId` / `TraceFlags`: active trace context when present; do not
  emit a span ID without its trace ID. Sampling does not authorize dropping logs.
- **JS / Winston bridge:** `logger.emit({ eventName })` sets native `EventName`.
  In Winston metadata, use `[ATTR_OTEL_EVENT_NAME]` (`otel.event.name`) only for
  intentional event records (plain `eventName` becomes an attribute).

## Attribute selection

Prefer stable named exports from `@opentelemetry/semantic-conventions` (such as
`ATTR_ERROR_TYPE`) over literal keys or deprecated aliases. Never invent fields
in standard or reserved `otel.*` namespaces; document custom fields under an
approved lowercase dot-separated namespace (`cdcp.*` or reverse-domain) with
`snake_case` components.

| Attribute                   | Type and admission                                                                                          |
| --------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `http.request.method`       | Known method string; unknown becomes `_OTHER`.                                                              |
| `http.route`                | Matched low-cardinality route template; omit when unavailable (never raw path).                             |
| `http.response.status_code` | Integer status for the described HTTP perspective (inbound vs. downstream).                                 |
| `http.request.resend_count` | Nonnegative HTTP resend ordinal (including redirects), not total job retries.                               |
| `error.type`                | Predictable low-cardinality fixed code or allowlisted canonical exception class; omit on success/non-error. |
| `exception.type`            | Admitted canonical class name of an actual exception (not a reason code).                                   |
| `exception.message`         | Optional diagnostic message with prohibited data removed or redacted.                                       |
| `exception.stacktrace`      | Optional bounded sanitized stack trace.                                                                     |

Custom field guidance: fixed operation names and dependency aliases (not URLs);
bounded outcome enums; optional custom reason only for distinct non-error detail
(never duplicate `error.type`); custom duration only when independent log timing
is required; keep correlation IDs out of metric labels, event names, and logger
names. Category is optional unless an approved schema or routing policy needs it.

## Canonical-event ownership and audit schemas

- Use one scoped accumulator and one terminal emitter per owned request or job
  (never mutable request fields on a global logger). Every return, rejection,
  and throw ends in one terminal event unless a named completion hook owns that
  branch. Helpers add approved fields or emit ordinary DEBUG/TRACE diagnostics
  without duplicating completion events.
- Streaming responses emit on finish/failure/close hooks with deduplicated
  callbacks. Lower layers add context and rethrow without logging or inventing
  statuses; the owning layer logs the failure once.
- **Audit and security events:** Route via an explicit approved schema and
  protected delivery policy (never inferred from severity or event-name prefix).
  Bypass sampling and ordinary level filters at call site, logger, collector,
  and destination. Include minimum approved actor/target references; use
  `error.type` only for errors.

## Severity numbers and decisions

Selected organization numbers within OpenTelemetry ranges (0 means unspecified,
not TRACE; reserve 10–12 against new first-party INFO2–INFO4 levels):

| Situation                                                  | Severity   | Notes                                                              |
| ---------------------------------------------------------- | ---------- | ------------------------------------------------------------------ |
| Fine-grained diagnostics (normally disabled)               | TRACE (1)  | Scoped investigation only.                                         |
| Component, dependency, network diagnostics / client cancel | DEBUG (5)  | Also fallback for HTTP 1xx–3xx when no custom HTTP sublevel exists |
| Final HTTP 1xx–3xx completion                              | DEBUG4 (8) | Winston `http` below `info`; dropped at production INFO.           |
| Normal lifecycle, service ready/stop, audit success        | INFO (9)   | Audit uses protected unsampled route.                              |
| Final inbound 4xx, retry attempts, degradation, auth deny  | WARN (13)  | Includes expected 400–429; auth denials use protected audit route. |
| Final inbound 5xx, downstream 4xx from our keys/req, fault | ERROR (17) | Includes deliberate 503 kill-switch and exhausted retries.         |
| Abnormal top-level process-ending failure                  | FATAL (21) | Never log config values; fallback ERROR (17) with `terminated`.    |

- HTTP status owns the access record; a 200 served via fallback stays DEBUG4
  with degraded outcome. If a downstream fault becomes the final 5xx, fold safe
  details into that canonical ERROR instead of duplicating stacks.
- **Platform adaptation:** Map Winston `http` below `info` to DEBUG4 (8) and
  verify production INFO drops successful HTTP before every transport while
  keeping 4xx (13) and 5xx (17). If no HTTP sublevel exists, use DEBUG (5). If
  FATAL is absent, emit ERROR (17) with outcome `terminated`. Fix bridge
  mis-mapping centrally in the shared adapter, never at call sites.

## Worked examples

- **Bad:** `warn("Invalid body: %j", body)`, then return 400.
- **Good:** one access event, WARN (13), `http.response.status_code: 400`,
  `error.type: "validation_failed"`.
- **Diagnostic (no `EventName`):** `{"message": "Dependency retry scheduled", "severity_number": 13, "severity_text": "WARN", "attributes": {"cdcp.dependency.name": "document_storage", "cdcp.retry.count": 1}}`
- **Canonical failure event:** `{"event_name": "cdcp.document.upload.finished", "message": "Document upload finished", "severity_number": 17, "severity_text": "ERROR", "attributes": {"cdcp.operation.outcome": "failure", "http.request.method": "POST", "http.route": "/documents", "http.response.status_code": 503, "error.type": "storage_unavailable", "cdcp.retry.count": 2}}`
- **Common replacements:** remove DTO/token/cookie/URL dumps; fold expected
  downstream 404 into the canonical event; log credential-caused downstream 401
  once as ERROR (17); move streaming completion out of `finally` to response
  lifecycle hooks.
