import type { ComponentProps, PropsWithChildren } from 'react';
import { useCallback, useEffect, useRef } from 'react';

import type { AlertType } from '~/components/contextual-alert';
import { ContextualAlert } from '~/components/contextual-alert';
import type { ValidationErrorAnalyticsArea } from '~/constants/adobe-analytics';
import * as adobeAnalytics from '~/utils/adobe-analytics.client';
import { cn } from '~/utils/tw-utils';

interface ErrorAlertProps extends ComponentProps<'section'> {
  /* Type of alert (eg. 'info', 'warning'; defaults to 'danger') */
  type?: AlertType;
}

export function ErrorAlert({ className, children, type = 'danger', tabIndex = -1, ...props }: ErrorAlertProps) {
  return (
    <section className={cn('mb-4', className)} {...props}>
      <ContextualAlert type={type} role="alert">
        {children}
      </ContextualAlert>
    </section>
  );
}

export interface UseErrorAlertOptions {
  /** Determines if the error alert should be shown. If true, the error alert component will be rendered. */
  readonly showErrorAlert: boolean;
  /** Descriptive ID assigned to the error alert component and reported to Adobe Analytics (e.g. `'verification-code-mismatch'`). */
  readonly errorAlertId: string;
  /** Adobe Analytics area prefix for validation error events (e.g. `'CDCP Online Application'` or `'CDCP Applicant Profile-Protected'`). */
  readonly analyticsArea: ValidationErrorAnalyticsArea;
}

/**
 * Custom hook for managing the error alert and its focus/scroll behavior.
 *
 * @param options Configuration for displaying, identifying, and tracking the error alert.
 */
export function useErrorAlert({ showErrorAlert, errorAlertId, analyticsArea }: UseErrorAlertOptions) {
  const alertRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (alertRef.current && showErrorAlert) {
      alertRef.current.scrollIntoView({ behavior: 'smooth' });
      alertRef.current.focus();

      if (adobeAnalytics.isConfigured()) {
        adobeAnalytics.pushValidationErrorEvent([errorAlertId], analyticsArea);
      }
    }
  }, [analyticsArea, errorAlertId, showErrorAlert]);

  const errorAlertComponent = useCallback(
    ({ children }: PropsWithChildren) => {
      return (
        showErrorAlert && (
          <ErrorAlert id={errorAlertId} ref={alertRef}>
            {children}
          </ErrorAlert>
        )
      );
    },
    [errorAlertId, showErrorAlert],
  );

  return {
    errorAlertId,
    ErrorAlert: errorAlertComponent,
  };
}
