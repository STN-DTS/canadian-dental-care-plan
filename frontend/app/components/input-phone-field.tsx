import { useState } from 'react';

import PhoneInput, { parsePhoneNumber } from 'react-phone-number-input/input';
import type { Country, Value } from 'react-phone-number-input/input';
import { useDebounceCallback } from 'usehooks-ts';

import { InputError } from '~/components/input-error';
import { InputHelp } from '~/components/input-help';
import { InputLabel } from '~/components/input-label';
import { cn } from '~/utils/tw-utils';

interface InputPhoneFieldProps extends OmitStrict<React.ComponentProps<typeof PhoneInput>, 'aria-errormessage' | 'aria-invalid' | 'aria-labelledby' | 'aria-required' | 'children' | 'value'> {
  defaultValue?: string;
  errorMessage?: string;
  helpMessagePrimary?: React.ReactNode;
  helpMessagePrimaryClassName?: string;
  helpMessageSecondary?: React.ReactNode;
  helpMessageSecondaryClassName?: string;
  id: string;
  label: string;
  name: string;
}

function normalizeToE164(phoneNumber: string | undefined, defaultCountry: Country): Value | undefined {
  if (!phoneNumber) {
    return undefined;
  }

  return parsePhoneNumber(phoneNumber, defaultCountry)?.number;
}

export function InputPhoneField(props: InputPhoneFieldProps) {
  const { 'aria-describedby': ariaDescribedby, className, defaultValue, defaultCountry, errorMessage, helpMessagePrimary, helpMessagePrimaryClassName, helpMessageSecondary, helpMessageSecondaryClassName, id, label, required, ...restProps } = props;
  const resolvedDefaultCountry = defaultCountry ?? 'CA';
  const [value, setValue] = useState<Value | undefined>(() => normalizeToE164(defaultValue, resolvedDefaultCountry));

  // Debounce the change handler to reduce re-renders and validation calls while the user is typing.
  // The handler fires only after the user pauses for 300ms, keeping the UI responsive without unnecessary updates.
  // See: https://gitlab.com/catamphetamine/react-phone-number-input/-/work_items/226#note_2012566937
  const debouncedSetValue = useDebounceCallback(setValue, 300);

  const inputWrapperId = `input-phone-field-${id}`;
  const inputErrorId = `${inputWrapperId}-error`;
  const inputHelpMessagePrimaryId = `${inputWrapperId}-help-primary`;
  const inputHelpMessageSecondaryId = `${inputWrapperId}-help-secondary`;
  const inputLabelId = `${inputWrapperId}-label`;

  const ariaDescribedbyIds =
    [
      !!ariaDescribedby && ariaDescribedby, //
      !!helpMessagePrimary && inputHelpMessagePrimaryId,
      !!helpMessageSecondary && inputHelpMessageSecondaryId,
    ]
      .filter(Boolean)
      .join(' ') || undefined;

  return (
    <div id={inputWrapperId}>
      <InputLabel id={inputLabelId} htmlFor={id} className="mb-2">
        {label}
      </InputLabel>
      {errorMessage && <InputError id={inputErrorId} fieldId={id} message={errorMessage} className="mb-2" />}
      {helpMessagePrimary && (
        <InputHelp id={inputHelpMessagePrimaryId} className={cn('mb-2', helpMessagePrimaryClassName)}>
          {helpMessagePrimary}
        </InputHelp>
      )}
      <PhoneInput
        aria-describedby={ariaDescribedbyIds}
        aria-errormessage={errorMessage ? inputErrorId : undefined}
        aria-invalid={!!errorMessage}
        aria-labelledby={inputLabelId}
        aria-required={required}
        defaultCountry={resolvedDefaultCountry}
        id={id}
        className={cn(
          'block rounded-lg border-gray-500 focus:border-blue-500 focus:ring-3 focus:ring-blue-500 focus:outline-hidden', //
          'disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-gray-100 disabled:opacity-70',
          'read-only:pointer-events-none read-only:cursor-not-allowed read-only:bg-gray-100 read-only:opacity-70',
          errorMessage && 'border-red-500 focus:border-red-500 focus:ring-red-500',
          className,
        )}
        onChange={debouncedSetValue}
        required={required}
        value={value}
        {...restProps}
      />
      {helpMessageSecondary && (
        <InputHelp id={inputHelpMessageSecondaryId} className={cn('mt-2', helpMessageSecondaryClassName)}>
          {helpMessageSecondary}
        </InputHelp>
      )}
    </div>
  );
}
