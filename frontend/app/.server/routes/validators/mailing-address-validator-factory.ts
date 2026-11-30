import { inject, injectable } from 'inversify';

import type { CacheFactory } from '~/.server/caching/cache-factory';
import type { LocalCache } from '~/.server/caching/local-cache';
import { TYPES } from '~/.server/constants';
import { Traced } from '~/.server/observability/decorator';
import type { AddressValidatorFactory } from '~/.server/routes/validators/';
import { DefaultMailingAddressValidator } from '~/.server/routes/validators/mailing-address-validator';
import type { MailingAddressValidator } from '~/.server/routes/validators/mailing-address-validator';

/**
 * Factory interface for creating mailing address validators.
 */
export interface MailingAddressValidatorFactory {
  /**
   * Creates a new mailing address validator for the given locale.
   * @param locale The locale to use for validation.
   * @returns A new mailing address validator.
   */
  createMailingAddressValidator(locale: AppLocale): Promise<MailingAddressValidator>;
}

@injectable()
export class DefaultMailingAddressValidatorFactory implements MailingAddressValidatorFactory {
  private readonly addressValidatorFactory: AddressValidatorFactory;
  private readonly validatorCache: LocalCache<MailingAddressValidator>;

  constructor(@inject(TYPES.AddressValidatorFactory) addressValidatorFactory: AddressValidatorFactory, @inject(TYPES.CacheFactory) cacheFactory: CacheFactory) {
    this.validatorCache = cacheFactory.createLocalCache<MailingAddressValidator>({ maxItems: 1 });
    this.addressValidatorFactory = addressValidatorFactory;
  }

  /**
   * Memoizes the creation of mailing address validators to reduce the number of times i18next files are read.
   * The most recently requested locale retains its validator instance.
   */
  @Traced()
  async createMailingAddressValidator(locale: AppLocale): Promise<MailingAddressValidator> {
    return await this.validatorCache.getOrSet(locale, () => new DefaultMailingAddressValidator(locale, this.addressValidatorFactory));
  }
}
