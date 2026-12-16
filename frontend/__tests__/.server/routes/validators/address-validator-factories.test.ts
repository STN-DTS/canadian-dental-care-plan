import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { AddressValidatorFactory } from '~/.server/routes/validators';
import { DefaultHomeAddressValidator } from '~/.server/routes/validators/home-address-validator';
import { DefaultHomeAddressValidatorFactory } from '~/.server/routes/validators/home-address-validator-factory';
import { DefaultMailingAddressValidator } from '~/.server/routes/validators/mailing-address-validator';
import { DefaultMailingAddressValidatorFactory } from '~/.server/routes/validators/mailing-address-validator-factory';

describe('Address validator factories', () => {
  it('creates home address validators synchronously for the requested locale', () => {
    const factory = new DefaultHomeAddressValidatorFactory(mock<AddressValidatorFactory>());

    expect(factory.createHomeAddressValidator('en')).toBeInstanceOf(DefaultHomeAddressValidator);
    expect(factory.createHomeAddressValidator('fr')).toBeInstanceOf(DefaultHomeAddressValidator);
  });

  it('creates mailing address validators synchronously for the requested locale', () => {
    const factory = new DefaultMailingAddressValidatorFactory(mock<AddressValidatorFactory>());

    expect(factory.createMailingAddressValidator('en')).toBeInstanceOf(DefaultMailingAddressValidator);
    expect(factory.createMailingAddressValidator('fr')).toBeInstanceOf(DefaultMailingAddressValidator);
  });
});
