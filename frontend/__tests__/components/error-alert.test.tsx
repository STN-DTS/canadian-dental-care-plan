import { render, screen } from '@testing-library/react';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useErrorAlert } from '~/components/error-alert';
import * as adobeAnalytics from '~/utils/adobe-analytics.client';

vi.mock(import('~/utils/adobe-analytics.client'), () => ({
  isConfigured: vi.fn(() => true),
  pushValidationErrorEvent: vi.fn(),
}));

Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
  configurable: true,
  value: vi.fn(),
});

function ErrorAlertHarness({ showErrorAlert }: { showErrorAlert: boolean }) {
  const { ErrorAlert } = useErrorAlert({
    showErrorAlert,
    errorAlertId: 'verification-code-mismatch',
    analyticsArea: 'CDCP Applicant Profile-Protected',
  });

  return <ErrorAlert>Verification code mismatch</ErrorAlert>;
}

describe('useErrorAlert', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(adobeAnalytics.isConfigured).mockReturnValue(true);
  });

  it('renders the alert and pushes a validation error event with the configured errorAlertId and analyticsArea when shown', () => {
    render(<ErrorAlertHarness showErrorAlert={true} />);

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Verification code mismatch');
    expect(alert.closest('section')).toHaveAttribute('id', 'verification-code-mismatch');
    expect(adobeAnalytics.pushValidationErrorEvent).toHaveBeenCalledExactlyOnceWith(['verification-code-mismatch'], 'CDCP Applicant Profile-Protected');
  });

  it('does not render or push an analytics event when hidden', () => {
    render(<ErrorAlertHarness showErrorAlert={false} />);

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(adobeAnalytics.pushValidationErrorEvent).not.toHaveBeenCalled();
  });
});
