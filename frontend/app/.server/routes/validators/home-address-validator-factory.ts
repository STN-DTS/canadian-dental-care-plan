import { inject, injectable } from 'inversify';

import { TYPES } from '~/.server/constants';
import { Traced } from '~/.server/observability/decorator';
import type { AddressValidatorFactory } from '~/.server/routes/validators/';
import { DefaultHomeAddressValidator } from '~/.server/routes/validators/home-address-validator';
import type { HomeAddressValidator } from '~/.server/routes/validators/home-address-validator';

/**
 * Factory interface for creating home address validators.
 */
export interface HomeAddressValidatorFactory {
  /**
   * Creates a new home address validator for the given locale.
   * @param locale The locale to use for validation.
   * @returns A new home address validator.
   */
  createHomeAddressValidator(locale: AppLocale): HomeAddressValidator;
}

@injectable()
export class DefaultHomeAddressValidatorFactory implements HomeAddressValidatorFactory {
  private readonly addressValidatorFactory: AddressValidatorFactory;

  constructor(@inject(TYPES.AddressValidatorFactory) addressValidatorFactory: AddressValidatorFactory) {
    this.addressValidatorFactory = addressValidatorFactory;
  }

  @Traced()
  createHomeAddressValidator(locale: AppLocale): HomeAddressValidator {
    return new DefaultHomeAddressValidator(locale, this.addressValidatorFactory);
  }
}
