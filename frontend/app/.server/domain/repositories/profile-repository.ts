import { Redacted } from 'effect';
import { inject, injectable } from 'inversify';

import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import type { UpdateAddressRequestEntity, UpdateCommunicationPreferenceRequestEntity, UpdateDentalBenefitsRequestEntity, UpdateEmailAddressRequestEntity, UpdatePhoneNumbersRequestEntity } from '~/.server/domain/entities';
import type { HttpClient } from '~/.server/http/http-client';
import type { Logger } from '~/.server/logging';
import { createLogger } from '~/.server/logging';
import { Traced } from '~/.server/observability/decorator';
import { throwAppError } from '~/.server/utils/error-utils';
import { buildEndpointUrl } from '~/.server/utils/url-utils';
import { ErrorCodes } from '~/errors/error-codes';

export interface ProfileRepository {
  /**
   * Updates communication preferences for a user.
   *
   * @param updateCommunicationPreferenceRequestEntity The communication preference request entity.
   * @returns A Promise that resolves when the update is complete.
   */
  updateCommunicationPreferences(updateCommunicationPreferenceRequestEntity: UpdateCommunicationPreferenceRequestEntity): Promise<void>;

  /**
   * Updates phone numbers for a user.
   *
   * @param updatePhoneNumbersRequestEntity The update phone number request entity.
   * @returns A Promise that resolves when the update is complete.
   */
  updatePhoneNumbers(updatePhoneNumbersRequestEntity: UpdatePhoneNumbersRequestEntity): Promise<void>;

  /**
   * Updates email address for a user.
   *
   * @param updateEmailAddressRequestEntity The email address request entity.
   * @returns A Promise that resolves when the update is complete.
   */
  updateEmailAddress(updateEmailAddressRequestEntity: UpdateEmailAddressRequestEntity): Promise<void>;

  /**
   * Updates dental benefits for a user.
   *
   * @param updateDentalBenefitsRequestEntity The update dental benefits request entity.
   * @returns A Promise that resolves when the update is complete.
   */
  updateDentalBenefits(updateDentalBenefitsRequestEntity: UpdateDentalBenefitsRequestEntity): Promise<void>;

  /**
   * Updates mailing and home addresses for a user.
   *
   * @param updateAddressRequestEntity The address request entity.
   * @returns A Promise that resolves when the update is complete.
   */
  updateAddresses(updateAddressRequestEntity: UpdateAddressRequestEntity): Promise<void>;

  /**
   * Retrieves metadata associated with the letter repository.
   *
   * @returns A record where the keys and values are strings representing metadata information.
   */
  getMetadata(): Record<string, string>;

  /**
   * Performs a health check to ensure that the letter repository is operational.
   *
   * @throws An error if the health check fails or the repository is unavailable.
   * @returns A promise that resolves when the health check completes successfully.
   */
  checkHealth(): Promise<void>;
}

type DefaultProfileRepositoryServerConfig = Pick<
  ServerConfig,
  'HTTP_PROXY_URL' | 'INTEROP_API_BASE_URI' | 'INTEROP_PROFILE_BASE_URI' | 'INTEROP_PROFILE_UPDATE_BENEFIT_APPLICATION_PATHNAME' | 'INTEROP_API_MAX_RETRIES' | 'INTEROP_API_BACKOFF_MS' | 'INTEROP_API_SUBSCRIPTION_KEY' | 'INTEROP_PROFILE_SUBSCRIPTION_KEY'
>;

@injectable()
export class DefaultProfileRepository implements ProfileRepository {
  private readonly log: Logger;
  private readonly serverConfig: DefaultProfileRepositoryServerConfig;
  private readonly httpClient: HttpClient;
  private readonly subscriptionKey: Redacted.Redacted<string>;
  private readonly updateBenefitApplicationUrl: string;

  constructor(
    @inject(TYPES.ServerConfig)
    serverConfig: DefaultProfileRepositoryServerConfig,
    @inject(TYPES.HttpClient) httpClient: HttpClient,
  ) {
    this.log = createLogger('DefaultProfileRepository');
    this.serverConfig = serverConfig;
    this.httpClient = httpClient;
    this.subscriptionKey = this.serverConfig.INTEROP_PROFILE_SUBSCRIPTION_KEY ?? this.serverConfig.INTEROP_API_SUBSCRIPTION_KEY;
    this.updateBenefitApplicationUrl = buildEndpointUrl(this.serverConfig.INTEROP_PROFILE_BASE_URI ?? this.serverConfig.INTEROP_API_BASE_URI, this.serverConfig.INTEROP_PROFILE_UPDATE_BENEFIT_APPLICATION_PATHNAME);
  }

  @Traced()
  async updateCommunicationPreferences(updateCommunicationPreferenceRequestEntity: UpdateCommunicationPreferenceRequestEntity): Promise<void> {
    this.log.trace('Updating communication preferences');

    const url = this.updateBenefitApplicationUrl;
    const response = await this.httpClient.instrumentedFetch('http.client.interop-api.update-benefit-application.communication-preferences.posts', url, {
      proxyUrl: this.serverConfig.HTTP_PROXY_URL,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Ocp-Apim-Subscription-Key': Redacted.value(this.subscriptionKey),
      },
      body: JSON.stringify(updateCommunicationPreferenceRequestEntity),
      retryOptions: {
        retries: this.serverConfig.INTEROP_API_MAX_RETRIES,
        backoffMs: this.serverConfig.INTEROP_API_BACKOFF_MS,
        // A 502 or lost response does not prove the update was not applied; do not replay it.
        retryOnTransportError: false,
      },
    });

    if (!response.ok) {
      await response.text();

      throwAppError('Communication preferences update failed.', ErrorCodes.API_PROF_COMMUNICATION_PREFERENCES_UPDATE_FAILED);
    }
  }

  @Traced()
  async updatePhoneNumbers(updatePhoneNumbersRequestEntity: UpdatePhoneNumbersRequestEntity): Promise<void> {
    this.log.trace('Updating phone numbers');

    const url = this.updateBenefitApplicationUrl;
    const response = await this.httpClient.instrumentedFetch('http.client.interop-api.update-benefit-application.phone-numbers.posts', url, {
      proxyUrl: this.serverConfig.HTTP_PROXY_URL,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Ocp-Apim-Subscription-Key': Redacted.value(this.subscriptionKey),
      },
      body: JSON.stringify(updatePhoneNumbersRequestEntity),
      retryOptions: {
        retries: this.serverConfig.INTEROP_API_MAX_RETRIES,
        backoffMs: this.serverConfig.INTEROP_API_BACKOFF_MS,
        // A 502 or lost response does not prove the update was not applied; do not replay it.
        retryOnTransportError: false,
      },
    });

    if (!response.ok) {
      await response.text();

      throwAppError('Phone numbers update failed.', ErrorCodes.API_PROF_PHONE_NUMBERS_UPDATE_FAILED);
    }
  }

  @Traced()
  async updateEmailAddress(updateEmailAddressRequestEntity: UpdateEmailAddressRequestEntity): Promise<void> {
    this.log.trace('Updating email address');

    const url = this.updateBenefitApplicationUrl;
    const response = await this.httpClient.instrumentedFetch('http.client.interop-api.update-benefit-application.email-address.posts', url, {
      proxyUrl: this.serverConfig.HTTP_PROXY_URL,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Ocp-Apim-Subscription-Key': Redacted.value(this.subscriptionKey),
      },
      body: JSON.stringify(updateEmailAddressRequestEntity),
      retryOptions: {
        retries: this.serverConfig.INTEROP_API_MAX_RETRIES,
        backoffMs: this.serverConfig.INTEROP_API_BACKOFF_MS,
        // A 502 or lost response does not prove the update was not applied; do not replay it.
        retryOnTransportError: false,
      },
    });

    if (!response.ok) {
      await response.text();

      throwAppError('Email address update failed.', ErrorCodes.API_PROF_EMAIL_ADDRESS_UPDATE_FAILED);
    }
  }

  @Traced()
  async updateDentalBenefits(updateDentalBenefitsRequestEntity: UpdateDentalBenefitsRequestEntity): Promise<void> {
    this.log.trace('Updating dental benefits');

    const url = this.updateBenefitApplicationUrl;
    const response = await this.httpClient.instrumentedFetch('http.client.interop-api.update-benefit-application.dental-benefits.posts', url, {
      proxyUrl: this.serverConfig.HTTP_PROXY_URL,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Ocp-Apim-Subscription-Key': Redacted.value(this.subscriptionKey),
      },
      body: JSON.stringify(updateDentalBenefitsRequestEntity),
      retryOptions: {
        retries: this.serverConfig.INTEROP_API_MAX_RETRIES,
        backoffMs: this.serverConfig.INTEROP_API_BACKOFF_MS,
        // A 502 or lost response does not prove the update was not applied; do not replay it.
        retryOnTransportError: false,
      },
    });

    if (!response.ok) {
      await response.text();

      throwAppError('Dental benefits update failed.', ErrorCodes.API_PROF_DENTAL_BENEFITS_UPDATE_FAILED);
    }
  }

  @Traced()
  async updateAddresses(updateAddressRequestEntity: UpdateAddressRequestEntity): Promise<void> {
    this.log.trace('Updating mailing and home addresses');

    const url = this.updateBenefitApplicationUrl;
    const response = await this.httpClient.instrumentedFetch('http.client.interop-api.update-benefit-application.mailing-and-home-addresses.posts', url, {
      proxyUrl: this.serverConfig.HTTP_PROXY_URL,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Ocp-Apim-Subscription-Key': Redacted.value(this.subscriptionKey),
      },
      body: JSON.stringify(updateAddressRequestEntity),
      retryOptions: {
        retries: this.serverConfig.INTEROP_API_MAX_RETRIES,
        backoffMs: this.serverConfig.INTEROP_API_BACKOFF_MS,
        // A 502 or lost response does not prove the update was not applied; do not replay it.
        retryOnTransportError: false,
      },
    });

    if (!response.ok) {
      await response.text();

      throwAppError('Mailing and home addresses update failed.', ErrorCodes.API_PROF_ADDRESSES_UPDATE_FAILED);
    }
  }

  getMetadata(): Record<string, string> {
    throw new Error('Method not implemented.');
  }

  async checkHealth(): Promise<void> {
    await Promise.reject(new Error('Method not implemented.'));
  }
}

@injectable()
export class MockProfileRepository implements ProfileRepository {
  private readonly log: Logger;

  constructor() {
    this.log = createLogger('MockProfileRepository');
  }

  async updateCommunicationPreferences(updateCommunicationPreferenceRequestEntity: UpdateCommunicationPreferenceRequestEntity): Promise<void> {
    this.log.debug('Mock updating communication preferences');

    this.log.debug('Successfully mock updated communication preferences');
    return await Promise.resolve();
  }

  async updatePhoneNumbers(updatePhoneNumbersRequestEntity: UpdatePhoneNumbersRequestEntity): Promise<void> {
    this.log.debug('Mock updating phone numbers');

    this.log.debug('Successfully mock updated phone numbers');
    return await Promise.resolve();
  }

  async updateDentalBenefits(updateDentalBenefitsRequestEntity: UpdateDentalBenefitsRequestEntity): Promise<void> {
    this.log.debug('Mock updating dental benefits');

    this.log.debug('Successfully mock updated dental benefits');
    return await Promise.resolve();
  }

  async updateEmailAddress(updateEmailAddressRequestEntity: UpdateEmailAddressRequestEntity): Promise<void> {
    this.log.debug('Mock updating email address');

    this.log.debug('Successfully mock updated email address');
    return await Promise.resolve();
  }

  async updateAddresses(updateAddressRequestEntity: UpdateAddressRequestEntity): Promise<void> {
    this.log.debug('Mock updating mailing and home addresses');

    this.log.debug('Successfully mock updated mailing and home addresses');
    return await Promise.resolve();
  }

  getMetadata(): Record<string, string> {
    return {
      mockEnabled: 'true',
    };
  }

  async checkHealth(): Promise<void> {
    return await Promise.resolve();
  }
}
