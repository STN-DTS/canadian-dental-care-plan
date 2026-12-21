# Dynatrace Classic Dashboards & Log Rules

This directory tracks Dynatrace Classic dashboard definitions and their paired
log-processing / log-metric configuration for `@cdcp-rcsd/frontend`.

Keeping these definitions in-repo lets developers and automated code reviews
detect when route IDs, `instrumentedFetch` metric prefixes, or structured
`cdcp.*` log fields change in ways that affect production dashboards.

## Dashboards

- [`dashboards/public-dashboard-today.json`](./dashboards/public-dashboard-today.json) —
  **Canadian Dental Care Plan (public dashboard -- today)** (`988 × 4978` px,
  67 tiles, laptop-width single column, strictly within Dynatrace Classic's
  `5016 × 5016` px limit).

### Updating the live dashboard in Dynatrace Classic

- **Updating the existing shared dashboard (`...` → Edit JSON):** keep `"id"`
  (`6ade1029-246d-4259-9a58-490eb9c0a4c6`), `"metadata"`, and
  `"dashboardMetadata.owner"` intact — Dynatrace Classic rejects **Edit JSON**
  saves if `"id"` is missing or `"owner"` is changed.
- **Importing a separate test copy (Dashboards Classic → Import):** remove the
  top-level `"id"` field and set `"dashboardMetadata.preset": false` in a local
  copy before uploading.
- **Chart height rule:** keep Data Explorer chart tiles at `height >= 228`
  (`6 × 38` px grid units) so Dynatrace Classic renders Y-axis scale numbers and
  X-axis timestamps.

## Coupled Frontend Metrics & Routes

When renaming or removing any of the following in `frontend/app/`, update
[`dashboards/public-dashboard-today.json`](./dashboards/public-dashboard-today.json)
(retaining legacy metric keys with `:default(0, always)` if historical
continuity is needed):

- **Outbound HTTP prefixes (`instrumentedFetch`):**
  - `http.client.interop-api.benefit-application.posts` (intakes + `400/500/502/503`)
  - `http.client.interop-api.benefit-application-renewal.posts` (renewals + `400/500/502`)
  - `http.client.interop-api.status.posts` & `http.client.interop-api.status-fnlndob.posts` (status checks + `400/500`)
  - `http.client.interop-api.get-doc-info-by-client-id.gets` & `http.client.interop-api.get-pdf-by-client-id.gets` (letters & PDFs)
  - `http.client.interop-api.update-benefit-application.{communication-preferences,dental-benefits,email-address,mailing-and-home-addresses,phone-numbers}.posts` (MSCA profile updates)
- **Server request counters (`entry.server.tsx`):**
  - `http.server.requests` & `http.server.requests.failed`
- **React Router route-ID counters (`request-counter-instrumentation.ts`):**
  - MSCA (`protected`) intakes: legacy v5–v6 `protected/apply/$id/{adult,adult-child,child}/review-*` + v7+ `protected/application/$id/intake-{adult,children,family}/submit`.
  - MSCA (`protected`) renewals: legacy v5–v6 `protected/renew/$id/review-and-submit` + v7+ `protected/application/$id/renewal-{adult,children,family}/submit`.
  - Online (`public`) intakes & renewals are derived as `API total − MSCA (protected)` because v7–v8.0.1's public-only `public/application/$id/full-*` routes submitted both intakes and renewals on the same route (alongside public-only `simplified-*` renewals); `full-*` and `simplified-*` never existed under `protected/`, so subtracting MSCA routes attributes all v5–v6 `public/{apply,renew}`, v7–v8.0.1 `public/application/{full,simplified}-*`, and post-v8.0.1 `public/application/{intake,renewal}-*` traffic to Online.
    - **Known limitation:** `countHttpStatus()` counts HTTP `< 400` responses—including repeat POST redirects when an already-submitted protected flow redirects back to confirmation—as route successes without calling the downstream API. Until channel-tagged `cdcp.application.submissions` counters ship (see _Planned Vendor-Neutral Business Metrics_ below), repeat MSCA POSTs can slightly overcount MSCA and undercount (or in low-volume windows produce negative) Online estimates.
  - MSCA profile views (`protected/profile/{contact-information,eligibility,applicant-information,dental-benefits,communication-preferences}`)
  - Document upload navigation (`protected/documents/{index,not-required}`, `protected/documents/upload/upload-form`)
  - Official languages (`public/application/$id/eligibility-requirements`, `protected/application/$id/{intake,renewal}/eligibility-requirements` + legacy `protected/application/$id/eligibility-requirements`, `public/status/index`, `protected/letters/index`, `protected/documents/index`, and MSCA profile views)
- **Structured log events (`upload-form-action.server.ts`):**
  - `cdcp.document_upload.attempt.completed` and `cdcp.document_upload.flow.finished` (see Log Metrics below).

## Dynatrace Classic Log Processing & Log Metrics (Document Uploads)

Enabled in production on **2026-12-18** (forward-looking from enablement; Classic
Log Metrics do not backfill historical logs).

### 1. Log Processing Rule (**Settings → Log Monitoring → Processing**)

- **Rule name:** `CDCP - Document Upload Business Events`
- **Matcher (LQL):**
  ```
  k8s.namespace.name="canada-dental-care-plan" AND (content="cdcp.document_upload.attempt.completed" OR content="cdcp.document_upload.flow.finished")
  ```
- **Processor definition:**
  ```
  PARSE(content, "JSON:parsed")
  | FIELDS_ADD(
      otel.event.name: parsed["otel.event.name"],
      cdcp.document_upload.attempt.number: parsed["cdcp.document_upload.attempt.number"],
      cdcp.document_upload.attempt.outcome: parsed["cdcp.document_upload.attempt.outcome"],
      cdcp.document_upload.files.submitted_count: parsed["cdcp.document_upload.files.submitted_count"],
      cdcp.document_upload.files.uploaded_count: parsed["cdcp.document_upload.files.uploaded_count"],
      cdcp.document_upload.files.failed_count: parsed["cdcp.document_upload.files.failed_count"],
      cdcp.document_upload.flow.attempt_count: parsed["cdcp.document_upload.flow.attempt_count"],
      cdcp.document_upload.flow.uploaded_total: parsed["cdcp.document_upload.flow.uploaded_total"]
  )
  | FIELDS_REMOVE(parsed)
  ```

### 2. Custom Attributes (**Settings → Log Monitoring → Custom attributes**)

Low-cardinality attributes registered for indexing and metric extraction
(do **not** add `cdcp.document_upload.flow.id` or `session.id`):

- `otel.event.name`
- `cdcp.document_upload.attempt.outcome`
- `cdcp.document_upload.flow.attempt_count`
- `cdcp.document_upload.flow.uploaded_total`
- `cdcp.document_upload.files.uploaded_count`
- `cdcp.document_upload.files.failed_count`

### 3. Log Metrics (**Settings → Log Monitoring → Metrics extraction**)

| Metric key                                | Matcher (LQL)                                                                                               | Measure                                                      | Dimension                                 |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ----------------------------------------- |
| `log.cdcp.document_upload.flows.finished` | `k8s.namespace.name="canada-dental-care-plan" AND otel.event.name="cdcp.document_upload.flow.finished"`     | Occurrence of log records                                    | `cdcp.document_upload.flow.attempt_count` |
| `log.cdcp.document_upload.flow.files`     | `k8s.namespace.name="canada-dental-care-plan" AND otel.event.name="cdcp.document_upload.flow.finished"`     | Attribute value: `cdcp.document_upload.flow.uploaded_total`  | —                                         |
| `log.cdcp.document_upload.flow.attempts`  | `k8s.namespace.name="canada-dental-care-plan" AND otel.event.name="cdcp.document_upload.flow.finished"`     | Attribute value: `cdcp.document_upload.flow.attempt_count`   | —                                         |
| `log.cdcp.document_upload.files.uploaded` | `k8s.namespace.name="canada-dental-care-plan" AND otel.event.name="cdcp.document_upload.attempt.completed"` | Attribute value: `cdcp.document_upload.files.uploaded_count` | —                                         |
| `log.cdcp.document_upload.files.failed`   | `k8s.namespace.name="canada-dental-care-plan" AND otel.event.name="cdcp.document_upload.attempt.completed"` | Attribute value: `cdcp.document_upload.files.failed_count`   | —                                         |
| `log.cdcp.document_upload.attempts`       | `k8s.namespace.name="canada-dental-care-plan" AND otel.event.name="cdcp.document_upload.attempt.completed"` | Occurrence of log records                                    | `cdcp.document_upload.attempt.outcome`    |

### 4. Audit Log Level (`loglevel="NONE"`)

Production JSON logs serialize `timestamp`, `level`, `label`, and `message`
first (`orderJsonFields()` in `winston-format.ts`). Standard levels (`info`,
`warn`, `error`) classify natively in Dynatrace OneAgent, while application
audit records (`"level":"audit"`, `"otel.event.name":"cdcp.audit.recorded"`) are
normalized to `loglevel="NONE"` with `dt.ingest.warnings: ["common_attr_corrected"]`
because `AUDIT` is not a built-in Dynatrace log level. Keeping `loglevel="NONE"`
for audit records is intentional — it provides a clean filter for audit events
without requiring an extra Dynatrace log processing rule.

## Planned Vendor-Neutral Business Metrics (Future)

To make dashboards portable across Dynatrace (Classic/Grail), Datadog, and
Prometheus/Grafana — and decouple them from route-ID renames, shared backend
APIs, and per-environment Log Metrics — prefer domain-level OpenTelemetry
`Counter` metrics (following `app/.server/observability/application-state-metrics.ts`)
with strictly bounded enum attributes (no `user.id`, `session.id`, `flow.id`, or
raw URLs) emitted at the domain outcome boundary:

- **Phase 1:**
  - `cdcp.application.submissions` (`{submission}`): `cdcp.application.flow` (`intake` \| `renewal`), `cdcp.application.channel` (`public` \| `protected`), `cdcp.applicant.type` (`adult` \| `children` \| `family`), `cdcp.locale` (`en` \| `fr`), `cdcp.outcome` (`confirmed` \| `failed`) — replaces multi-route subtraction formulas.
  - `cdcp.document_upload.files` (`{file}`): `cdcp.document_upload.outcome` (`uploaded` \| `unsafe` \| `rejected` \| `error`), `cdcp.locale` — replaces Classic Log Metrics for file counts.
  - `cdcp.document_upload.flows` (`{flow}`): `cdcp.document_upload.attempt_bucket` (`1` \| `2` \| `3+`), `cdcp.locale`, paired with `cdcp.document_upload.flow.files` and `cdcp.document_upload.flow.attempts` for exact averages (`sum / sum`).
- **Phase 2:**
  - `cdcp.status_check.requests` (`{check}`): `method` (`sin` \| `basic_info`), `outcome` (`found` \| `not_found` \| `error`), `locale`.
  - `cdcp.profile.updates` (`{update}`): `section` (`mailing_address` \| `home_address` \| `email` \| `phone` \| `dental_benefits` \| `child_dental_benefits` \| `comm_preferences`), `outcome` (`succeeded` \| `failed`), `locale`.
  - `cdcp.letters.actions` (`{action}`): `action` (`list_viewed` \| `pdf_downloaded`), `outcome` (`succeeded` \| `failed`), `locale`.
  - `cdcp.portal.views` (`{view}`): `journey` (`intake_entry` \| `status_checker` \| `letters` \| `profile` \| `documents_list` \| `documents_upload` \| `documents_not_required`), `locale`.
