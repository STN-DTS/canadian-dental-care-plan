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
  without logging raw error objects.
- **Known legacy defect in `pushFormSubmitEvent`:** `adobe-analytics.client.ts`
  currently contains an inner `catch (error) { console.warn('...', error); }`
  that shadows `withAdobeAnalytics`'s redacted catch. Do not replicate this
  pattern in new helpers; flag raw-error logging in reviews and remove the
  inner catch (with a thrown-error canary test) whenever touching that helper.

| Helper                                      | `adobeDataLayer` payload                                              | Call sites & constraints                                                                                                                                                                        |
| ------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pushPageviewEvent(url)`                    | `{ event: 'pageLoad', page: { url: '<host><pathname>' } }`            | Centralized in `frontend/app/root.tsx` on `location.pathname` changes; query string and hash stripped.                                                                                          |
| `pushErrorEvent(403 \| 404 \| 500)`         | `{ event: 'error', error: { name: '404' } }`                          | Error layout components (`public-layout.tsx`, `protected-layout.tsx`).                                                                                                                          |
| `pushValidationErrorEvent(fieldIds)`        | `{ event: 'error', error: { name: 'ESDC-EDSC:...:<id1>\|<id2>' } }`   | Auto-emitted once per validation run by `<ErrorSummaryProvider>` / `error-summary-effects.ts`, and by `useErrorAlert`. Field IDs only (never error text or user input); truncated to 255 chars. |
| `pushFormSubmitEvent(formName, formValues)` | `{ event: 'formSubmit', form: { name, list: 'radio:id:code\|...' } }` | Coded `checkbox` or `radio` selections only (`ReadonlyMap<string, { elementType: 'checkbox' \| 'radio'; value: string }>`). Never send free text or PII.                                        |

## Clean target taxonomy (`data-gc-analytics-*`)

Wire attribute names and the `ESDC-EDSC:` org prefix are fixed by GoC Launch.
Enforce clean, unambiguous values on all new code and aggressively flag legacy
drift in reviews.

### `data-gc-analytics-customclick`

Canonical format:

```text
ESDC-EDSC:<Area[-Protected][-Flow]>:<Specific English action> click
```

Rules:

- **No space after `:`** (`ESDC-EDSC:Area:Action click`, never `: Action click`).
- **Match the route's actual area and flow**:
  - Public application: `CDCP Online Application Form-{Entry|Spoke|Intake_Adult|Intake_Child|Intake_Family|Renewal_Adult|Renewal_Child|Renewal_Family}`
  - Protected application: `CDCP Online Application Form-Protected-{Entry|Spoke|Intake_Adult|Intake_Child|Intake_Family|Renewal_Adult|Renewal_Child|Renewal_Family}`
  - Protected profile: `CDCP Applicant Profile-Protected`
  - Protected documents: `CDCP Applicant Documents-Protected`
  - Protected letters: `CDCP Letters-Protected` (flag legacy `CDCP Letters Click:` drift)
  - Public status checker: uses declarative `data-gc-analytics-formname` / `data-gc-analytics-formsubmit` today; if adding custom clicks there, use `ESDC-EDSC:CDCP Status Checker:<Specific English action> click` and confirm with Web Analytics if aligning with existing status reports.
  - Never hardcode `CDCP Online Application Form` inside shared components when
    rendered across profile, documents, or status routes; parameterize or pass
    the caller's area context.
- **Specific, English, unambiguous action**:
  - Always write actions in English regardless of active UI locale.
  - Ban generic `:Action click` labels — name the actual control and context
    (e.g., `Edit child dental benefits click`, `Review application click`).
  - Use a consistent trailing `click` suffix (flag `button click`, mid-string
    `Click`, or missing `click`).
- **MSCA protected header nav exception**: Uses the GoC MSCA namespace
  `ESDC-EDSC_MSCA-MSDC-SCH:Nav Menu:<item>` (`my-dashboard`, `inbox`, `profile`,
  `security`, `contact`, `signOut`). Verify `<item>` matches the actual link
  (flag shipped copy-paste bugs such as Inbox emitting `my-dashboard`, and note
  that renaming it to `inbox` requires Web Analytics sign-off before merging).

### Form submissions (`pushFormSubmitEvent` vs. declarative form attributes)

- **Coded radio/checkbox selections**: Attach `data-gc-analytics-value={code}`
  (lookup code, never localized display text or user input) on inputs and emit
  `pushFormSubmitEvent(formName, formValues)` after a confirmed submission
  before navigating away. Scope DOM lookups to a form ref (or read from
  validated submission state) rather than broad `document.querySelector` calls.
- **Declarative form attributes**: `data-gc-analytics-formname` +
  `data-gc-analytics-formsubmit="submit"` (used on Status Checker) remain valid
  wire attributes, but new values must omit any leading space after `:` and
  pair every tracked submit control with `data-gc-analytics-formsubmit` or
  `data-gc-analytics-customclick`.

### Validation errors & inline error alerts

- Let `<ErrorSummaryProvider>` drive field validation tracking automatically so
  events fire once per validation run in DOM order.
- Always pass a specific, descriptive `errorAlertId` to
  `useErrorAlert(showErrorAlert, 'verification-code-mismatch')`; flag callers
  that rely on the bare default `'error-alert'`.
- `pushValidationErrorEvent(fieldIds)` currently hardcodes
  `ESDC-EDSC:CDCP Online Application:` inside `adobe-analytics.client.ts`. Flag
  non-application reuse (profile, documents, status) during reviews — fixing it
  requires parameterizing the helper and getting Web Analytics sign-off before
  changing shipped `error.name` values.

### Footer navigation (`data-gc-analytics-navigation`)

- Keep `Footer:Footer:<label>` wire shape. Flag localized interpolated labels
  (`Footer:Footer:${t(...)}`) as drift when English-normalized reporting is
  expected unless Web Analytics confirms Launch normalizes bilingual labels.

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
// Bad: wrong flow prefix, space after colon, generic action, default errorAlertId
const { ErrorAlert } = useErrorAlert(showAlert);
<ErrorAlert>{t('invalid-code')}</ErrorAlert>;
<Button data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Intake_Adult: Action click">{t('save')}</Button>;

// Good: accurate protected profile area, specific English action, specific errorAlertId
const { ErrorAlert } = useErrorAlert(showAlert, 'invalid-verification-code');
<ErrorAlert>{t('invalid-code')}</ErrorAlert>;
<Button data-gc-analytics-customclick="ESDC-EDSC:CDCP Applicant Profile-Protected:Save communication preferences click">{t('save')}</Button>;
```
