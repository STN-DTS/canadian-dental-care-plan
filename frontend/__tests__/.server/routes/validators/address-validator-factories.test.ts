import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { AddressValidatorFactory } from '~/.server/routes/validators';
import { DefaultHomeAddressValidator } from '~/.server/routes/validators/home-address-validator';
import { DefaultHomeAddressValidatorFactory } from '~/.server/routes/validators/home-address-validator-factory';
import { DefaultMailingAddressValidator } from '~/.server/routes/validators/mailing-address-validator';
import { DefaultMailingAddressValidatorFactory } from '~/.server/routes/validators/mailing-address-validator-factory';

import { createTestCacheFactory } from '../../caching/fixtures/test-cache-factory';
import type { TestCacheFactory } from '../../caching/fixtures/test-cache-factory';

describe('Address validator factory caches', () => {
  let cacheFactory: TestCacheFactory;

  beforeEach(() => {
    cacheFactory = createTestCacheFactory();
  });

  afterEach(async () => {
    await cacheFactory.close();
  });

  it('retains home validator class instances for the most recent locale', async () => {
    const factory = new DefaultHomeAddressValidatorFactory(mock<AddressValidatorFactory>(), cacheFactory);
    const english = await factory.createHomeAddressValidator('en');
    expect(english).toBeInstanceOf(DefaultHomeAddressValidator);
    expect(await factory.createHomeAddressValidator('en')).toBe(english);

    const french = await factory.createHomeAddressValidator('fr');
    expect(french).not.toBe(english);
    expect(await factory.createHomeAddressValidator('fr')).toBe(french);
    expect(await factory.createHomeAddressValidator('en')).not.toBe(english);
  });

  it('retains mailing validator class instances for the most recent locale', async () => {
    const factory = new DefaultMailingAddressValidatorFactory(mock<AddressValidatorFactory>(), cacheFactory);
    const english = await factory.createMailingAddressValidator('en');
    expect(english).toBeInstanceOf(DefaultMailingAddressValidator);
    expect(await factory.createMailingAddressValidator('en')).toBe(english);

    const french = await factory.createMailingAddressValidator('fr');
    expect(french).not.toBe(english);
    expect(await factory.createMailingAddressValidator('fr')).toBe(french);
    expect(await factory.createMailingAddressValidator('en')).not.toBe(english);
  });
});
