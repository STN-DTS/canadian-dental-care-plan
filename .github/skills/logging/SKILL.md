---
name: logging
description: 'Implement and review privacy-first logging with OpenTelemetry LogRecords, EventRecords, and semantic conventions (**WORKFLOW SKILL**). USE FOR: add logging, review logging code, fix log levels, redact sensitive data, log exceptions, audit events, access logs. DO NOT USE FOR: metrics, span design, alert rules, incident response, log analysis.'
---

# Logging

Implement privacy-first logging at every level (DEBUG/TRACE included).
Priority: privacy, severity, diagnostics, cost. See
[events & severity](./references/events-and-severity.md),
[sensitive data](./references/sensitive-data.md),
[review](./references/review.md).

## Workflow

1. **Detect path.** Locate logger, OTel bridge, sinks, and completion hook.
2. **Admit fields.** Exclude SINs, PII, secrets, cookies, raw URLs, and whole
   objects; require human approval for schema changes.
3. **Classify record.** Omit `EventName` on diagnostics; set native `EventName`
   on events. Apply severities below and fixed `error.type` on faults.
4. **Own completion.** Emit one canonical completion event per owned unit; route
   audit and security unsampled.
5. **Run canaries.** Send synthetic SIN, email, and token canaries through sinks;
   report unavailable sinks.

## Severity

- HTTP 1xx–3xx (`http`): **DEBUG4 (8)** (dropped at prod INFO)
- Normal & audit success: **INFO (9)**
- Inbound 4xx, retries, denials: **WARN (13)**
- Inbound 5xx, downstream/unit faults: **ERROR (17)**
- Process-ending fault: **FATAL (21)**

## Examples

Bad: `warn("Invalid body: %j", body)`. Good: WARN (13) with
`http.response.status_code: 400`, `error.type: "validation_failed"`. See
[examples](./references/events-and-severity.md#worked-examples).

## Troubleshooting

- **Leak:** Redact at emission; report field and sink without values.
- **Missing level:** Map FATAL to ERROR (17) `terminated` or HTTP 1xx–3xx to
  DEBUG (5); verify prod INFO filtering.
