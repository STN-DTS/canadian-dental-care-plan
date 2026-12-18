import { StrictMode } from 'react';

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { MemoryRouter } from 'react-router';

import { describe, expect, it, vi } from 'vitest';

import { CardContent, CardHeader, CardTitle } from '~/components/card';
import { ErrorSummary } from '~/components/error-summary';
import { ErrorSummaryProvider } from '~/components/error-summary-provider';
import { HubNextButton, HubSectionCard, HubSectionError } from '~/components/hub-section-card';
import { useHubNavigationValidation } from '~/hooks';

const mockNavigate = vi.fn();

vi.mock(import('react-router'), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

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
  const { validationAttempt, showErrors, triggerValidation } = useHubNavigationValidation(allCompleted);

  return (
    <MemoryRouter>
      <ErrorSummaryProvider actionData={validationAttempt} analyticsArea="CDCP Online Application">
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
        <HubNextButton variant="primary" canContinue={allCompleted} onValidationFailed={triggerValidation} to="/next-step">
          Next step
        </HubNextButton>
      </ErrorSummaryProvider>
    </MemoryRouter>
  );
}

function MultiChildHarness() {
  const { validationAttempt, showErrors, triggerValidation } = useHubNavigationValidation(false);

  return (
    <MemoryRouter>
      <ErrorSummaryProvider actionData={validationAttempt} analyticsArea="CDCP Online Application">
        <ErrorSummary data-testid="error-summary" />
        <HubSectionCard id="child-1-dental-insurance-section" hasError={showErrors}>
          {showErrors && <HubSectionError cardId="child-1-dental-insurance-section" sectionTitle="Access to private dental insurance or coverage" childNumber={1} />}
          <CardHeader>
            <CardTitle>Access to private dental insurance or coverage</CardTitle>
          </CardHeader>
        </HubSectionCard>
        <HubSectionCard id="child-2-dental-insurance-section" hasError={showErrors}>
          {showErrors && <HubSectionError cardId="child-2-dental-insurance-section" sectionTitle="Access to private dental insurance or coverage" childNumber={2} />}
          <CardHeader>
            <CardTitle>Access to private dental insurance or coverage</CardTitle>
          </CardHeader>
        </HubSectionCard>
        <HubNextButton variant="primary" canContinue={false} onValidationFailed={triggerValidation} to="/next-step">
          Next step
        </HubNextButton>
      </ErrorSummaryProvider>
    </MemoryRouter>
  );
}

describe('Hub navigation validation', () => {
  it('shows no errors on initial load and prevents navigation with summary + card errors on Next click', async () => {
    mockNavigate.mockClear();
    render(<HubHarness sections={{ first: { completed: false }, second: { completed: true } }} />, { wrapper: StrictMode });

    expect(screen.queryByTestId('error-summary')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    const nextButton = screen.getByRole('button', { name: /Next step/ });
    expect(nextButton.className).toContain('text-[#2B4380]');
    expect(nextButton.className).not.toContain('bg-[#26374A]');
    fireEvent.click(nextButton);

    expect(mockNavigate).not.toHaveBeenCalled();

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

  it('clears errors and navigates once all sections are completed', async () => {
    mockNavigate.mockClear();
    const { rerender } = render(<HubHarness sections={{ first: { completed: false }, second: { completed: false } }} />, { wrapper: StrictMode });

    const nextButton = screen.getByRole('button', { name: /Next step/ });
    fireEvent.click(nextButton);

    expect(mockNavigate).not.toHaveBeenCalled();

    const summary = await screen.findByTestId('error-summary');
    await waitFor(() => expect(within(summary).getAllByRole('link')).toHaveLength(2));

    rerender(<HubHarness sections={{ first: { completed: true }, second: { completed: false } }} />);
    await waitFor(() => expect(within(summary).getAllByRole('link')).toHaveLength(1));

    rerender(<HubHarness sections={{ first: { completed: true }, second: { completed: true } }} />);
    await waitFor(() => expect(screen.queryByTestId('error-summary')).not.toBeInTheDocument());

    expect(nextButton.className).toContain('bg-[#26374A]');
    fireEvent.click(nextButton);
    expect(mockNavigate).toHaveBeenCalledWith('/next-step');
  });

  it('includes the child number in summary links when childNumber is provided', async () => {
    render(<MultiChildHarness />, { wrapper: StrictMode });
    fireEvent.click(screen.getByRole('button', { name: /Next step/ }));

    const summary = await screen.findByTestId('error-summary');
    const summaryLinks = within(summary).getAllByRole('link');
    expect(summaryLinks).toHaveLength(2);
    expect(summaryLinks[0]).toHaveAttribute('href', '#child-1-dental-insurance-section');
    expect(summaryLinks[1]).toHaveAttribute('href', '#child-2-dental-insurance-section');
    expect(summaryLinks[0]?.textContent).not.toBe(summaryLinks[1]?.textContent);
  });
});
