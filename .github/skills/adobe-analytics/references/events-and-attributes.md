# Adobe Analytics events and attributes

Wire contracts and target naming taxonomy for `window.adobeDataLayer` events and
`data-gc-analytics-*` attributes in `frontend/app/`.

## Fixed wire contracts (GoC Launch wrapper)

All programmatic events must go through
`frontend/app/utils/adobe-analytics.client.ts`. Never invoke `_satellite` or
integrate Adobe Web SDK directly; CDCP loads the GoC Adobe Analytics team's
custom Launch wrapper script.

- Guard call sites in React effects/handlers with
  `if (adobeAnalytics.isConfigured())` before calling helpers so unconfigured
  environments do not emit noisy warnings.
- Inside helpers, wrap pushes with `withAdobeAnalytics((adobeDataLayer) => ...)`
  which checks configuration, `window.adobeDataLayer`, and catches exceptions
  without logging raw error objects. Never add an inner `catch (error)` that
  logs raw exception objects to `console.warn`.

| Helper                                      | `adobeDataLayer` payload                                               | Call sites & constraints                                                                                                                                                                                                 |
| ------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pushPageviewEvent(url)`                    | `{ event: 'pageLoad', page: { url: '<host><pathname>' } }`             | Centralized in `frontend/app/root.tsx` on `location.pathname` changes; query string and hash stripped.                                                                                                                   |
| `pushErrorEvent(403 \| 404 \| 500)`         | `{ event: 'error', error: { name: '404' } }`                           | Error layout components (`public-layout.tsx`, `protected-layout.tsx`).                                                                                                                                                   |
| `pushValidationErrorEvent(fieldIds, area)`  | `{ event: 'error', error: { name: 'ESDC-EDSC:<area>:<id1>\|<id2>' } }` | Auto-emitted once per validation run by `<ErrorSummaryProvider analyticsArea={...}>` / `error-summary-effects.ts`, and by `useErrorAlert`. Requires typed `ValidationErrorAnalyticsArea`. Field IDs only; max 255 chars. |
| `pushFormSubmitEvent(formName, formValues)` | `{ event: 'formSubmit', form: { name, list: 'radio:id:code\|...' } }`  | Coded `checkbox` or `radio` selections only (`ReadonlyMap<string, { elementType: 'checkbox' \| 'radio'; value: string }>`). Never send free text or PII.                                                                 |

## Clean target taxonomy (`data-gc-analytics-*`)

Wire attribute names and the `ESDC-EDSC:` org prefix are fixed by GoC Launch.
Canonical area identifiers live in `frontend/app/constants/adobe-analytics.ts`
(`CUSTOM_CLICK_ANALYTICS_AREA` / `CustomClickAnalyticsArea` and
`VALIDATION_ERROR_ANALYTICS_AREA` / `ValidationErrorAnalyticsArea`, unified as
`AnalyticsArea`). Enforce clean, unambiguous values on all new code and
aggressively flag legacy drift in reviews.

### `data-gc-analytics-customclick`

Canonical format:

```text
ESDC-EDSC:<Area[-Protected][-Flow]>:[<Page or dialog> - ]<Specific English action> click
```

Rules:

- **No space after `:`** (`ESDC-EDSC:Area:Action click`, never `: Action click`).
- **Keep Area at the product/journey level and place page/dialog context first
  inside the action (`<Page> - <Action> click`)** when an area spans multiple
  pages or dialogs (e.g.
  `ESDC-EDSC:CDCP Applicant Documents-Protected:Documents submitted - Return to dashboard click`,
  `ESDC-EDSC:CDCP Applicant Profile-Protected:Applicant information - Return to dashboard click`,
  `ESDC-EDSC:CDCP Online Application Form-Protected-Spoke:Phone number - Save click`,
  `ESDC-EDSC:CDCP Online Application Form-Spoke:Address suggestion dialog - Use selected address click`).
  Keeping `<Page>` before `<Action>` preserves left-to-right hierarchy
  (`Org : Area : Page - Action click`), groups clicks by page in flat Adobe
  Analytics reports, and keeps `click` directly attached to the button action
  rather than the page title. Do not explode Area into per-page sub-areas.
- **Match the route's actual area and flow (`CustomClickAnalyticsArea`)**:
  - Public application: `CDCP Online Application Form` (layout/timeout) and `CDCP Online Application Form-{Entry|Spoke|Intake_Adult|Intake_Child|Intake_Family|Renewal_Adult|Renewal_Child|Renewal_Family}`
  - Protected application: `CDCP Online Application Form-Protected` (layout/timeout/data-unavailable) and `CDCP Online Application Form-Protected-{Entry|Spoke|Intake_Adult|Intake_Child|Intake_Family|Renewal_Adult|Renewal_Child|Renewal_Family}`
  - Protected profile: `CDCP Applicant Profile-Protected`
  - Protected documents: `CDCP Applicant Documents-Protected`
  - Protected letters: `CDCP Letters-Protected` (flag legacy `CDCP Letters Click:` drift)
  - Public status checker: `CDCP Status Checker` (plus declarative `data-gc-analytics-formname="ESDC-EDSC:Canadian Dental Care Plan Status Checker"` / `data-gc-analytics-formsubmit="submit"`).
  - Never hardcode `CDCP Online Application Form` inside shared components when
    rendered across profile, documents, or status routes; require an explicit
    `analyticsArea: CustomClickAnalyticsArea` prop from the caller.
- **Specific, English, unambiguous action**:
  - Always write actions in English regardless of active UI locale.
  - Ban generic `:Action click` labels — name the actual control and context
    (e.g., `Edit child dental benefits click`, `Review application click`).
  - Use a consistent trailing `click` suffix (flag `button click`, mid-string
    `Click`, or missing `click`).
- **MSCA protected header nav exception**: Uses the GoC MSCA namespace
  `ESDC-EDSC_MSCA-MSDC-SCH:Nav Menu:<item>` (`my-dashboard`, `inbox`, `profile`,
  `security`, `contact`, `signOut`). Verify `<item>` matches the actual link
  (for example Inbox must emit `inbox`, not `my-dashboard`).

### Form submissions (`pushFormSubmitEvent` vs. declarative form attributes)

- **Coded radio/checkbox selections**: Attach `data-gc-analytics-value={code}`
  (lookup code, never localized display text or user input) on inputs and emit
  `pushFormSubmitEvent(formName, formValues)` after a confirmed submission
  before navigating away. Scope DOM lookups to a form ref (or read from
  validated submission state) rather than broad `document.querySelector` calls.
- **Declarative form attributes**: `data-gc-analytics-formname` +
  `data-gc-analytics-formsubmit="submit"` (used on Status Checker) remain valid
  wire attributes, but values must omit any leading space after `:` and
  pair every tracked submit control with `data-gc-analytics-formsubmit` or
  `data-gc-analytics-customclick`.

### Validation errors & inline error alerts

- Let `<ErrorSummaryProvider actionData={...} analyticsArea={...}>` drive field
  validation tracking automatically so events fire once per validation run in
  DOM order. `analyticsArea` is required and typed as
  `ValidationErrorAnalyticsArea`.
- Always pass an options object with a specific, descriptive `errorAlertId` and
  route-accurate `analyticsArea` to `useErrorAlert`:
  `useErrorAlert({ showErrorAlert, errorAlertId: 'verification-code-mismatch', analyticsArea: 'CDCP Applicant Profile-Protected' })`.
  Never use generic `'error-alert'` IDs.
- Validation error areas (`ValidationErrorAnalyticsArea`) use:
  `CDCP Online Application`, `CDCP Online Application-Protected`,
  `CDCP Applicant Profile-Protected`, `CDCP Applicant Documents-Protected`,
  `CDCP Status Checker`, and `CDCP Stub Login`.

### Footer navigation (`data-gc-analytics-navigation`)

- Keep `Footer:Footer:<English label>` wire shape (for example
  `Footer:Footer:Contact us`, `Footer:Footer:Terms and conditions`,
  `Footer:Footer:Privacy`). Flag localized interpolated labels
  (`Footer:Footer:${t(...)}`) as drift.

### Breaking-change guardrail for already-shipped strings

- When flagging or fixing legacy drift on **already-shipped** analytics strings
  (renaming an existing `customclick`, `formName`, or `error.name` value),
  explicitly call out **Web Analytics team sign-off** before merging so
  historical dashboards and Launch rules do not silently split.

## Worked examples

### Good: coded form submission with `isConfigured()` guard

```tsx
const formRef = useRef<HTMLFormElement>(null);

useEffect(() => {
  if (!actionData?.success || !adobeAnalytics.isConfigured()) return;

  const formValues = new Map<string, { elementType: 'checkbox' | 'radio'; value: string }>();
  const checked = formRef.current?.querySelector<HTMLInputElement>('input[name="preferredMethod"]:checked');
  const code = checked?.dataset.gcAnalyticsValue;
  if (code) {
    formValues.set('preferred-method', { elementType: 'radio', value: code });
  }

  adobeAnalytics.pushFormSubmitEvent('ESDC-EDSC:CDCP Communication preferences in MSCA profile', formValues);
}, [actionData]);
```

### Bad vs. good: custom click and inline error alert

```tsx
// Bad: wrong flow prefix, space after colon, generic action, generic errorAlertId
const { ErrorAlert } = useErrorAlert({
  showErrorAlert: showAlert,
  errorAlertId: 'error-alert',
  analyticsArea: 'CDCP Online Application',
});
<ErrorAlert>{t('invalid-code')}</ErrorAlert>;
<Button data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Intake_Adult: Action click">{t('save')}</Button>;

// Good: accurate protected profile area, specific English action, specific errorAlertId
const { ErrorAlert } = useErrorAlert({
  showErrorAlert: showAlert,
  errorAlertId: 'invalid-verification-code',
  analyticsArea: 'CDCP Applicant Profile-Protected',
});
<ErrorAlert>{t('invalid-code')}</ErrorAlert>;
<Button data-gc-analytics-customclick="ESDC-EDSC:CDCP Applicant Profile-Protected:Communication preferences - Save click">{t('save')}</Button>;
```
