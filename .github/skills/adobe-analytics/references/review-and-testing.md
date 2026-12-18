# Adobe Analytics review and testing

Privacy rules, aggressive drift review checklist, and test verification for
`frontend/` and `gitops/`.

## Privacy & error-logging rules

- **Zero PII in analytics**: Never include SINs, client numbers, applicant or
  child names, dates of birth, emails, phone numbers, addresses, free-text
  inputs, validation error messages, query parameters, or raw UUIDs in
  `adobeDataLayer` events, `data-gc-analytics-*` attributes, `dcterms.title`, or
  `page.url`.
- **Redact client warning logs**: Catch blocks around `adobeDataLayer.push` must
  log a static message only — **never** pass raw `error` objects to
  `console.warn` (follow `withAdobeAnalytics` in `adobe-analytics.client.ts`).
  Flag any `console.warn('...', error)` in analytics helpers as a privacy bug
  because thrown errors can carry form payloads or tokens.
- **255-character limit**: Validation error names (`pushValidationErrorEvent`)
  must remain truncated to `255` characters and contain field IDs only.

## Aggressive review checklist

Flag every unmet item below during implementation or PR review (full rules in
[events & attributes](events-and-attributes.md) and
[URLs, metadata & config](urls-metadata-and-config.md)):

1. **GoC wire contracts**: Uses `adobe-analytics.client.ts` only (no `_satellite`
   or Adobe Web SDK); `data-gc-analytics-*` names, `dcterms.*` tags, and
   `ESDC-EDSC:` (or `ESDC-EDSC_MSCA-MSDC-SCH:Nav Menu:` on MSCA nav) are intact.
2. **UUIDs & URL grouping**: Dynamic resource ID params are strict UUIDs
   validated with `isValidId` (never `nanoid`; bounded params like `:lang`
   exempt) and covered by `handle: { transformAdobeAnalyticsUrl }`; `pageLoad`
   omits query/hash.
3. **Metadata hygiene**: Routes wrap `meta` in `mergeMeta` (preserving
   `dcterms.accessRights = '1'` on protected routes), pass PII-free
   `dcTermsTitle` to `getTitleMetaTags`, keep `property`/`name` keys aligned,
   and avoid `dcterms:title` typos.
4. **Custom click taxonomy**: Product/journey-level area from
   `CustomClickAnalyticsArea` (with `-Protected` where required; multi-page
   areas use `<Page> - <Action> click`), no space after `:`, specific English
   action (no `:Action click`), consistent trailing `click`, and accurate MSCA
   nav targets.
5. **Forms, errors & redaction**: `pushFormSubmitEvent` sends coded
   `checkbox`/`radio` values only (from `data-gc-analytics-value`, scoped to
   the form/state), call sites guard with `isConfigured()`, `useErrorAlert`
   takes an options object with a specific `errorAlertId` (not `'error-alert'`)
   and required `ValidationErrorAnalyticsArea`, `<ErrorSummaryProvider>` passes
   required `analyticsArea`, and catch blocks never log raw `error` objects.
6. **Web Analytics sign-off**: Any PR renaming an already-shipped `customclick`,
   `formName`, or `error.name` string explicitly calls out Web Analytics team
   sign-off before merging.
7. **GoC wrapper CSP & GitOps**: Synchronous jQuery precedes
   `ADOBE_ANALYTICS_SRC`; `csp-utils.ts` retains `adobeAnalyticsCSP` and
   `'unsafe-inline'`; `gitops/prod` uses the prod Launch script and nonprod
   overlays use staging or omit `ADOBE_ANALYTICS_SRC`.

## Testing & verification

Existing unit test suites to extend and run:

- `frontend/__tests__/utils/adobe-analytics.client.test.ts` — verify
  `isConfigured`, `withAdobeAnalytics` error redaction with synthetic canaries
  (SIN, email, token), `pushPageviewEvent`, `pushErrorEvent`,
  `pushValidationErrorEvent` 255-char cap, and `pushFormSubmitEvent`.
- `frontend/__tests__/route-helpers/adobe-analytics-route-helpers.test.ts` —
  verify UUID replacement to `:id:`, multiple/trailing UUIDs, and non-UUID
  passthrough.
- `frontend/__tests__/.server/utils/csp-utils.test.ts` — verify
  `adobeAnalyticsCSP` domains and `'unsafe-inline'` in `script-src`.
- `frontend/__tests__/components/error-summary.test.tsx` — mock
  `~/utils/adobe-analytics.client` and verify validation errors emit once per
  validation run in DOM order.

Commands from repository root:

```bash
pnpm test \
  frontend/__tests__/utils/adobe-analytics.client.test.ts \
  frontend/__tests__/route-helpers/adobe-analytics-route-helpers.test.ts \
  frontend/__tests__/.server/utils/csp-utils.test.ts \
  frontend/__tests__/components/error-summary.test.tsx
```

For GitOps config changes, render the affected overlay or prod manifest:

```bash
kubectl kustomize gitops/nonprod/overlays/<environment>
kubectl kustomize gitops/prod
```
