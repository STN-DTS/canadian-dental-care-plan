---
name: adobe-analytics
description: 'Implement and review Adobe Analytics tracking, URL grouping, metadata, CSP, and GitOps config (**WORKFLOW SKILL**). USE FOR: adobeDataLayer, data-gc-analytics-*, click tracking, push*Event, transformAdobeAnalyticsUrl, AA URL grouping, dcterms.title, ADOBE_ANALYTICS_SRC, Launch CSP/jQuery, GitOps Launch URLs. DO NOT USE FOR: page-ids.ts Screen IDs, OTel logs, Dynatrace APM, Adobe Web SDK.'
---

# Adobe Analytics

GoC Launch wrapper: [events](references/events-and-attributes.md),
[config](references/urls-metadata-and-config.md),
[review](references/review-and-testing.md).

## Workflow

1. **Contracts.** `adobe-analytics.client.ts` only (no `_satellite`/Web SDK);
   keep `data-gc-analytics-*`, `dcterms.*`, `ESDC-EDSC:` (MSCA nav).
2. **URLs.** UUID IDs (no `nanoid`; `:lang` exempt) +
   `transformAdobeAnalyticsUrl` (`:id:`); omit query/hash.
3. **PII.** `mergeMeta` + PII-free `dcTermsTitle`, `dcterms.accessRights`
   `'1'`/`'2'`, 255-char cap, coded values, redacted logs.
4. **Taxonomy.** `ESDC-EDSC:<Area>:<Action> click` (no space after `:`); ban
   `:Action click`/`'error-alert'`; flag shipped renames for Web Analytics.
5. **CSP & GitOps.** Keep jQuery, `adobeAnalyticsCSP`, `'unsafe-inline'`; prod
   Launch in `prod`, staging/omitted in nonprod. Run `pnpm test` +
   `kubectl kustomize`.

## Examples

Bad: `ESDC-EDSC:CDCP Form: Action click`. Good:
`ESDC-EDSC:CDCP Applicant Profile-Protected:Save click`.
[More](references/events-and-attributes.md#worked-examples).

## Troubleshooting

- **Split URLs:** UUIDs + `transformAdobeAnalyticsUrl`.
- **CSP:** `'unsafe-inline'` + jQuery.
- **Warnings:** `isConfigured()`.
