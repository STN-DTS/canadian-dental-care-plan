import { useCallback, useState } from 'react';
import type { MouseEvent } from 'react';

/**
 * Manages client-side navigation validation state for hub pages.
 *
 * Keeps the Next navigation link interactive instead of disabled. When the user
 * clicks Next before all required sections are completed, navigation is prevented
 * and `validationAttempt` increments so `<ErrorSummaryProvider>` starts a new
 * validation run (focusing `<ErrorSummary>` and reporting analytics).
 */
export function useHubNavigationValidation(canContinue: boolean) {
  const [validationAttempt, setValidationAttempt] = useState(0);

  const showErrors = validationAttempt > 0 && !canContinue;

  const handleNextClick = useCallback(
    (event: MouseEvent<HTMLAnchorElement>) => {
      if (!canContinue) {
        event.preventDefault();
        setValidationAttempt((count) => count + 1);
      }
    },
    [canContinue],
  );

  return {
    validationAttempt,
    showErrors,
    handleNextClick,
  };
}
