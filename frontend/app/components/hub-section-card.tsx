import type { ComponentProps } from 'react';

import type { Params, To } from 'react-router';
import { useNavigate } from 'react-router';

import { invariant } from '@dts-stn/invariant';
import { useTranslation } from 'react-i18next';

import { Card } from '~/components/card';
import { InputError } from '~/components/input-error';
import { NavigationButton } from '~/components/navigation-buttons';
import { getPathById } from '~/utils/route-utils';
import { cn } from '~/utils/tw-utils';

interface HubSectionCardProps extends ComponentProps<typeof Card> {
  id: string;
  hasError: boolean;
}

/**
 * Wrapper around {@link Card} for hub page sections that applies focusable
 * error styling matching the document upload error pattern when validation fails.
 */
export function HubSectionCard({ id, hasError, className, ...props }: HubSectionCardProps) {
  return (
    <Card id={id} tabIndex={hasError ? -1 : undefined} aria-describedby={hasError ? `${id}-error` : undefined} className={cn(hasError && 'border-red-500 focus:border-red-500 focus:ring-3 focus:ring-red-500 focus:outline-hidden', className)} {...props} />
  );
}

interface HubSectionErrorProps {
  cardId: string;
  sectionTitle: string;
  childNumber?: number;
  className?: string;
}

/**
 * Displays an incomplete-section validation error inside a {@link HubSectionCard}
 * and registers it with the nearest `<ErrorSummaryProvider>`.
 */
export function HubSectionError({ cardId, sectionTitle, childNumber, className }: HubSectionErrorProps) {
  const { t } = useTranslation('common');
  const message = childNumber !== undefined ? t(($) => $.hubNavigationValidation.incompleteChildSection, { section: sectionTitle, childNumber }) : t(($) => $.hubNavigationValidation.incompleteSection, { section: sectionTitle });

  return <InputError id={`${cardId}-error`} className={cn('mx-6', className)} fieldId={cardId} message={message} />;
}

interface HubNextButtonProps extends OmitStrict<ComponentProps<typeof NavigationButton>, 'direction' | 'onClick' | 'type' | 'variant'> {
  canContinue: boolean;
  onValidationFailed: () => void;
  params?: Params;
  routeId?: string;
  to?: To;
  variant?: ComponentProps<typeof NavigationButton>['variant'];
}

/**
 * Enabled Next navigation `<button>` for hub pages that validates completion
 * before navigating, preventing alternate link activation (e.g. middle-click)
 * from bypassing incomplete hub sections.
 */
export function HubNextButton({ canContinue, onValidationFailed, params, routeId, to, variant = 'primary', ...props }: HubNextButtonProps) {
  const navigate = useNavigate();

  const handleClick = () => {
    if (!canContinue) {
      onValidationFailed();
      return;
    }

    const target = to ?? (routeId ? getPathById(routeId, params) : undefined);
    invariant(target, 'Either to or routeId must be provided');
    void navigate(target);
  };

  return <NavigationButton type="button" direction="next" variant={canContinue ? variant : 'secondary'} onClick={handleClick} {...props} />;
}
