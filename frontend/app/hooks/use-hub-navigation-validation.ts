import { useCallback, useState } from 'react';

/**
 * Manages client-side navigation validation state for hub pages.
 *
 * Keeps the Next navigation button interactive instead of disabled. When the
 * user activates Next before all required sections are completed,
 * `triggerValidation` increments `validationAttempt` so `<ErrorSummaryProvider>`
 * starts a new validation run (focusing `<ErrorSummary>` and reporting analytics).
 */
export function useHubNavigationValidation(canContinue: boolean) {
  const [validationAttempt, setValidationAttempt] = useState(0);

  const showErrors = validationAttempt > 0 && !canContinue;

  const triggerValidation = useCallback(() => {
    setValidationAttempt((count) => count + 1);
  }, []);

  return {
    validationAttempt,
    showErrors,
    triggerValidation,
  };
}
