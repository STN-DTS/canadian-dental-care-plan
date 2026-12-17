import { StrictMode } from 'react';

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { describe, expect, it, vi } from 'vitest';

import { CardContent, CardHeader, CardTitle } from '~/components/card';
import { ErrorSummary } from '~/components/error-summary';
import { ErrorSummaryProvider } from '~/components/error-summary-provider';
import { HubSectionCard, HubSectionError } from '~/components/hub-section-card';
import { useHubNavigationValidation } from '~/hooks';

vi.mock(import('~/utils/adobe-analytics.client'), () => ({
  isConfigured: vi.fn(() => false),
  pushValidationErrorEvent: vi.fn(),
}));

Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
  configurable: true,
  value: vi.fn(),
});

interface HubHarnessProps {
  sections: {
    first: { completed: boolean };
    second: { completed: boolean };
  };
}

function HubHarness({ sections }: HubHarnessProps) {
  const allCompleted = sections.first.completed && sections.second.completed;
  const { validationAttempt, showErrors, handleNextClick } = useHubNavigationValidation(allCompleted);

  return (
    <ErrorSummaryProvider actionData={validationAttempt}>
      <ErrorSummary data-testid="error-summary" />
      <HubSectionCard id="first-section" hasError={showErrors && !sections.first.completed}>
        {showErrors && !sections.first.completed && <HubSectionError cardId="first-section" sectionTitle="First section" />}
        <CardHeader>
          <CardTitle>First section</CardTitle>
        </CardHeader>
        <CardContent>First content</CardContent>
      </HubSectionCard>
      <HubSectionCard id="second-section" hasError={showErrors && !sections.second.completed}>
        {showErrors && !sections.second.completed && <HubSectionError cardId="second-section" sectionTitle="Second section" />}
        <CardHeader>
          <CardTitle>Second section</CardTitle>
        </CardHeader>
        <CardContent>Second content</CardContent>
      </HubSectionCard>
      <a href="#next-step" onClick={handleNextClick}>
        Next
      </a>
    </ErrorSummaryProvider>
  );
}

describe('Hub navigation validation', () => {
  it('shows no errors on initial load and prevents navigation with summary + card errors on Next click', async () => {
    render(<HubHarness sections={{ first: { completed: false }, second: { completed: true } }} />, { wrapper: StrictMode });

    expect(screen.queryByTestId('error-summary')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    const nextLink = screen.getByRole('link', { name: 'Next' });
    const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
    fireEvent(nextLink, clickEvent);

    expect(clickEvent.defaultPrevented).toBe(true);

    const summary = await screen.findByTestId('error-summary');
    await waitFor(() => expect(summary).toHaveFocus());

    const summaryLinks = within(summary).getAllByRole('link');
    expect(summaryLinks).toHaveLength(1);
    expect(summaryLinks[0]).toHaveAttribute('href', '#first-section');

    const firstCard = document.getElementById('first-section');
    expect(firstCard).toHaveAttribute('tabindex', '-1');
    expect(firstCard).toHaveAttribute('aria-describedby', 'first-section-error');
    expect(firstCard?.className).toContain('border-red-500');

    const secondCard = document.getElementById('second-section');
    expect(secondCard).not.toHaveAttribute('tabindex');
    expect(secondCard).not.toHaveAttribute('aria-describedby');
  });

  it('clears errors and allows navigation once all sections are completed', async () => {
    const { rerender } = render(<HubHarness sections={{ first: { completed: false }, second: { completed: false } }} />, { wrapper: StrictMode });

    const nextLink = screen.getByRole('link', { name: 'Next' });
    fireEvent.click(nextLink);

    const summary = await screen.findByTestId('error-summary');
    await waitFor(() => expect(within(summary).getAllByRole('link')).toHaveLength(2));

    rerender(<HubHarness sections={{ first: { completed: true }, second: { completed: false } }} />);
    await waitFor(() => expect(within(summary).getAllByRole('link')).toHaveLength(1));

    rerender(<HubHarness sections={{ first: { completed: true }, second: { completed: true } }} />);
    await waitFor(() => expect(screen.queryByTestId('error-summary')).not.toBeInTheDocument());

    const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
    fireEvent(nextLink, clickEvent);
    expect(clickEvent.defaultPrevented).toBe(false);
  });
});
