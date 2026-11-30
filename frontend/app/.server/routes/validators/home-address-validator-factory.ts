import { inject, injectable } from 'inversify';

import type { CacheFactory } from '~/.server/caching/cache-factory';
import type { LocalCache } from '~/.server/caching/local-cache';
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
  createHomeAddressValidator(locale: AppLocale): Promise<HomeAddressValidator>;
}

@injectable()
export class DefaultHomeAddressValidatorFactory implements HomeAddressValidatorFactory {
  private readonly addressValidatorFactory: AddressValidatorFactory;
  private readonly validatorCache: LocalCache<HomeAddressValidator>;

  constructor(@inject(TYPES.AddressValidatorFactory) addressValidatorFactory: AddressValidatorFactory, @inject(TYPES.CacheFactory) cacheFactory: CacheFactory) {
    this.validatorCache = cacheFactory.createLocalCache<HomeAddressValidator>({ maxItems: 1 });
    this.addressValidatorFactory = addressValidatorFactory;
  }

  /**
   * Memoizes the creation of home address validators to reduce the number of times i18next files are read.
   * The most recently requested locale retains its validator instance.
   */
  @Traced()
  async createHomeAddressValidator(locale: AppLocale): Promise<HomeAddressValidator> {
    return await this.validatorCache.getOrSet(locale, () => new DefaultHomeAddressValidator(locale, this.addressValidatorFactory));
  }
}
