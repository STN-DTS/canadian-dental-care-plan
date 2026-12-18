# URL sanitization, metadata, CSP, and GitOps config

Rules for dynamic route URLs, GCWeb `dcterms.*` metadata, GoC custom Launch
wrapper loading/CSP, and GitOps environment configuration.

## Dynamic URL sanitization & UUID invariant

- **Strict UUIDs for dynamic resource IDs**: Dynamic resource identifier route
  parameters (application IDs, child IDs, upload/document IDs, session resource
  IDs) **must** be standard 8-4-4-4-12 UUIDs validated with `isValidId()` in
  `frontend/app/utils/id-utils.ts`. Bounded static routing parameters such as
  `:lang` (`en`/`fr`) are exempt. Never use `nanoid` or arbitrary opaque strings
  as resource IDs — downstream systems cannot automatically strip non-UUID
  identifiers, and Adobe Analytics needs to group pageviews by unique route
  pattern rather than splitting reports per instance ID.
- **Attach `transformAdobeAnalyticsUrl` on every resource-ID route or layout**:
  Export `handle: { transformAdobeAnalyticsUrl }` from
  `frontend/app/route-helpers/adobe-analytics-route-helpers.ts` on any route or
  parent layout whose URL contains a dynamic UUID resource segment (including
  protected application, public application, profile child routes, and document
  upload routes).
- **Default placeholder is `':id:'`**: `transformAdobeAnalyticsUrl(url)` replaces
  every `isValidId(segment)` path segment with `':id:'` (e.g.,
  `/en/protected/documents/upload/:id:/submitted`). Do not rely on brittle
  hardcoded path-segment index removal.
- **Strip query strings and hashes**: `frontend/app/root.tsx` builds
  `new URL(location.pathname, origin)` before calling
  `transformAdobeAnalyticsUrl` and `pushPageviewEvent`. Never pass
  `location.search` or `location.hash` into `page.url`.

```ts
import { transformAdobeAnalyticsUrl } from '~/route-helpers/adobe-analytics-route-helpers';
import type { RouteHandleData } from '~/utils/route-utils';

export const handle = {
  i18nPreloadNamespace: ['documents', 'gcweb'],
  transformAdobeAnalyticsUrl,
} as const satisfies RouteHandleData;
```

## GCWeb `dcterms.*` metadata & PII-free titles

GoC Adobe Launch reads `dcterms.*` meta tags to classify pages and page titles:

- **Defaults (`frontend/app/root.tsx`)**: Sets `{ name: 'dcterms.accessRights', content: '2' }`
  (public), `dcterms.service = 'ESDC-EDSC_CDCP-RCSD'`, `dcterms.language`
  (`eng` or `fra`), `dcterms.creator`, `dcterms.spatial = 'Canada'`, and
  `dcterms.subject`.
- **Protected routes (`frontend/app/routes/protected/layout.tsx`)**: Overrides
  `{ name: 'dcterms.accessRights', content: '1' }` (authenticated) via
  `mergeMeta`. Always wrap child route `meta` exports in `mergeMeta` — a bare
  `meta` function replaces parent descriptors and drops
  `dcterms.accessRights = '1'` plus `root.tsx`'s `dcterms.*` defaults.
- **Meta key contract (`property` vs `name`)**: `getTitleMetaTags` in
  `frontend/app/utils/seo-utils.ts` emits `{ property: 'dcterms.title' }`,
  whereas `dcterms.accessRights` and other `dcterms.*` tags use
  `{ name: 'dcterms.*' }`. `mergeMeta` deduplicates `name` only against `name`
  and `property` only against `property`, so always use `getTitleMetaTags` +
  `mergeMeta` instead of hand-writing mismatched descriptors.
- **PII-free `dcterms.title`**: Whenever a route's visible `<title>` includes an
  applicant name, child name, or other PII, pass a separate sanitized
  `dcTermsTitle` (for example, child ordinal/number instead of child name) as
  the second argument to `getTitleMetaTags(title, dcTermsTitle)`.
- **Exact tag name**: Always use `dcterms.title` (period), never `dcterms:title`
  (colon typo).

```ts
import { mergeMeta } from '~/utils/meta-utils';
import { getTitleMetaTags } from '~/utils/seo-utils';

// Visible <title> may greet by child name, but dcterms.title must omit PII.
// mergeMeta preserves dcterms.accessRights = '1' from protected/layout.tsx.
export const meta: Route.MetaFunction = mergeMeta(({ loaderData }) => {
  return getTitleMetaTags(
    loaderData.meta.title, // e.g. "Dental benefits for Alex"
    loaderData.meta.dcTermsTitle, // e.g. "Dental benefits for Child 1"
  );
});
```

## GoC custom Launch wrapper, script loading & CSP

CDCP does **not** use Adobe Web SDK directly; it loads the **GoC Adobe Analytics
team's custom Launch wrapper script**. That wrapper imposes two hard runtime
constraints:

1. **Synchronous jQuery before Launch (`frontend/app/root.tsx`)**: When both
   `env.ADOBE_ANALYTICS_SRC` and `env.ADOBE_ANALYTICS_JQUERY_SRC` are present,
   render `<script src={env.ADOBE_ANALYTICS_JQUERY_SRC} ... />` synchronously
   before `<script src={env.ADOBE_ANALYTICS_SRC} ... />` in `<head>`. Do not
   remove jQuery or break script ordering while the GoC wrapper depends on it.
2. **CSP relaxations (`frontend/app/.server/utils/csp-utils.ts`)**: Keep all
   `adobeAnalyticsCSP` directives (`*.demdex.net`, `cm.everesttech.net`,
   `assets.adobedtm.com`, `*.omtrdc.net`, `code.jquery.com`) and retain
   `'unsafe-inline'` in `script-src`. Although `nonce` is passed into
   `generateContentSecurityPolicy(nonce)`, the GoC Launch wrapper requires
   `'unsafe-inline'` and breaks if CSP is tightened to nonce-only `'strict-dynamic'`.
3. **Environment validation (`frontend/app/utils/env-utils.ts`)**:
   - `ADOBE_ANALYTICS_SRC`: optional URL; empty string `""` normalizes to
     `undefined` via `preprocess()` to disable Adobe Analytics cleanly.
   - `ADOBE_ANALYTICS_JQUERY_SRC`: URL defaulting to
     `https://code.jquery.com/jquery-3.7.1.min.js`.
4. **Root `ErrorBoundary` awareness**: `root.tsx`'s `ErrorBoundary` renders a
   bare shell without `<Scripts />` or analytics tags, so client-side
   `pushErrorEvent` only executes inside nested layouts (`localized-layout.tsx`,
   `protected/layout.tsx`) or hydrated error routes (`catchall.tsx`).

## GitOps & local environment policy

All deployed environments configure `ADOBE_ANALYTICS_SRC` via Kustomize
ConfigMaps (`configs/frontend/config.conf`), never in `ExternalSecret` or Vault
manifests.

| Environment                                                                                                  | Config file                                                  | Required `ADOBE_ANALYTICS_SRC` policy                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Production (`prod`)**                                                                                      | `gitops/prod/configs/frontend/config.conf`                   | **MUST** set the prod Launch script: `https://assets.adobedtm.com/be5dfd287373/9b9cb7867b5b/launch-59d77766b86a.min.js`                                                                                          |
| **Nonprod overlays** (`int1`, `int2`, `isams`, `otto`, `perf`, `staging`, `uat1`, `uat2`, `dev`, `training`) | `gitops/nonprod/overlays/<env>/configs/frontend/config.conf` | **MUST** either set the nonprod staging Launch script (`https://assets.adobedtm.com/be5dfd287373/9b9cb7867b5b/launch-cad75bf2f0d2-staging.min.js`) **or omit** `ADOBE_ANALYTICS_SRC` to disable Adobe Analytics. |
| **Local dev**                                                                                                | `frontend/.env` (`frontend/.env.example`)                    | Use the nonprod staging Launch script when testing analytics, or omit/blank `ADOBE_ANALYTICS_SRC` to disable it.                                                                                                 |

Hard rules:

- **Never** put the prod Launch URL in any nonprod overlay, `.env.example`, or
  local `.env`.
- **Never** omit `ADOBE_ANALYTICS_SRC` or substitute the staging Launch URL in
  `gitops/prod/configs/frontend/config.conf`.
- Keep `ADOBE_ANALYTICS_JQUERY_SRC` unset in GitOps unless intentionally
  overriding the application default (`https://code.jquery.com/jquery-3.7.1.min.js`).
