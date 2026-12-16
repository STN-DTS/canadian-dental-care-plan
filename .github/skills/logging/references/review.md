# Detect, migrate, and review

## Detect the logging path

- Locate the approved logger, structured-field API, exception serializer,
  request completion hook, trace context, and audit destination.
- Trace emission through filters, formatters, auto-instrumentation, collectors,
  and every sink (including bootstrap and emergency output).
- Consult applicable OpenTelemetry conventions before naming attributes or
  events; map source levels to [severity numbers](./events-and-severity.md#severity-numbers-and-decisions)
  in the shared adapter, not at call sites.
- If no approved logging path exists, report the gap; do not substitute console
  output or add an unapproved library.

## Migrate in verifiable units

1. Inventory call sites, completion owners, exception hooks, sinks, filters,
   dashboards, alerts, and audit consumers.
2. Flag suspected disclosure paths without changing the attribute schema until
   a human explicitly approves additions, removals, renames, or redefinitions.
   Verify documented purpose before flagging identifier-shaped fields. Never
   dual-write unsafe legacy records; report historical exposure via incident
   handling.
3. Classify each record (ordinary diagnostic vs. named event vs. canonical
   completion owner) and remove duplicate exception logs and breadcrumbs.
4. Centralize severity and approved category/route mapping while keeping audit
   and security delivery protected.
5. Update downstream consumers for incompatible schema changes and verify real
   emitted records before moving to the next unit.

## Minimum gate for every logging change

- Every field has an approved purpose, type, bounds, and destination; no whole
  objects or prohibited values enter the record.
- A human explicitly approved any attribute schema change; the change summary
  lists every changed field and reason, and tests verify both admitted fields
  and absent prohibited/undeclared fields.
- Standard attributes keep defined semantics; custom fields use approved
  namespaces without duplicating `error.type`, mixing inbound/downstream HTTP
  statuses, or conflating HTTP resend ordinals with total retries.
- Category is omitted unless required by an approved schema or routing policy.
- Messages are fixed; diagnostics omit `EventName`; named events export native
  `EventName`, occurrence `Timestamp`, and typed attributes (never deprecated
  `event.name`).
- Canonical HTTP events map 1xx–3xx to DEBUG4 (8) (or DEBUG 5 fallback, dropped
  at production INFO), inbound 4xx to WARN (13), and inbound 5xx to ERROR (17).
- One terminal event owns each request/job result; exception detail appears
  once; trace context survives async boundaries without cross-request leakage.
- Synthetic canary and backend level-mapping suites pass across every enabled
  sink, and raised ordinary thresholds or disabled trace sampling never suppress
  audit or security records. Report any unavailable sink as a validation gap.

## Pipeline changes and operations

- **Pipeline gate:** Test serializer failure, exporter outage, queue overflow,
  flush timeout, emergency fallback, and newly enabled sinks or bridges. Use
  bounded async buffers and shutdown deadlines; export failure must not alter
  business outcomes.
- **Volume:** Run production diagnostics at INFO (filtering successful HTTP);
  scope DEBUG/TRACE investigations with an owner and expiry without relaxing
  privacy. Retain failures by default; never sample or threshold-filter audit
  and security events.
- **Bounds and alerts:** Bound record size, lengths, stack depth, and hot-loop
  logs; alert on user impact and missing telemetry.

## Sources

Organization policy defines the exact HTTP severity mapping, reserved sublevels,
identifier prohibitions, exception privacy controls, canonical completion
ownership, and unsampled audit routing.

- **OpenTelemetry:** [Logs data model](https://opentelemetry.io/docs/specs/otel/logs/data-model/),
  [Semantic conventions](https://opentelemetry.io/docs/specs/semconv/),
  [Naming](https://opentelemetry.io/docs/specs/semconv/general/naming/),
  [HTTP attributes](https://opentelemetry.io/docs/specs/semconv/registry/attributes/http/),
  [HTTP spans](https://opentelemetry.io/docs/specs/semconv/http/http-spans/),
  [Error attributes](https://opentelemetry.io/docs/specs/semconv/registry/attributes/error/),
  [Exceptions in logs](https://opentelemetry.io/docs/specs/semconv/exceptions/exceptions-logs/),
  [Event conventions](https://opentelemetry.io/docs/specs/semconv/general/events/),
  [Event registry](https://opentelemetry.io/docs/specs/semconv/registry/attributes/event/),
  [OTel event attributes](https://opentelemetry.io/docs/specs/semconv/registry/attributes/otel/#otel-event-attributes).
- **Privacy & security:** [OWASP Logging Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html),
  [OWASP A09:2021](https://owasp.org/Top10/2021/A09_2021-Security_Logging_and_Monitoring_Failures/),
  Canada Privacy Act (R.S.C., 1985, c. P-21).
- **Operational practice:** [Stripe canonical log lines](https://stripe.com/blog/canonical-log-lines),
  [Boris Tane wide events](https://boristane.com/blog/observability-wide-events-101/),
  [Logging sucks](https://loggingsucks.com/),
  [Dash0 logging practices](https://www.dash0.com/guides/logging-best-practices),
  [Honeycomb logging checklist](https://www.honeycomb.io/blog/engineers-checklist-logging-best-practices),
  [Gordol logging practices](https://gist.github.com/gordol/04bd623f769f42de566b8580e36dcd29).
