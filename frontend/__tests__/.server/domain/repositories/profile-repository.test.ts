import { Redacted } from 'effect';
import { Response } from 'undici';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { ServerConfig } from '~/.server/configs';
import type { UpdateAddressRequestEntity, UpdateCommunicationPreferenceRequestEntity, UpdateDentalBenefitsRequestEntity, UpdateEmailAddressRequestEntity, UpdatePhoneNumbersRequestEntity } from '~/.server/domain/entities';
import { DefaultProfileRepository } from '~/.server/domain/repositories/profile-repository';
import type { HttpClient } from '~/.server/http/http-client';
import { ErrorCodes } from '~/errors/error-codes';

describe('DefaultProfileRepository', () => {
  let serverConfigMock: Pick<ServerConfig, 'INTEROP_API_BASE_URI' | 'INTEROP_PROFILE_UPDATE_BENEFIT_APPLICATION_PATHNAME' | 'HTTP_PROXY_URL' | 'INTEROP_API_SUBSCRIPTION_KEY' | 'INTEROP_API_MAX_RETRIES' | 'INTEROP_API_BACKOFF_MS'>;

  beforeEach(() => {
    serverConfigMock = {
      INTEROP_API_BASE_URI: 'https://api.example.com',
      INTEROP_PROFILE_UPDATE_BENEFIT_APPLICATION_PATHNAME: '/dental-care/applicant-information/dts/v1/update-benefit-application',
      HTTP_PROXY_URL: 'https://proxy.example.com',
      INTEROP_API_SUBSCRIPTION_KEY: Redacted.make('SUBSCRIPTION_KEY'),
      INTEROP_API_MAX_RETRIES: 3,
      INTEROP_API_BACKOFF_MS: 100,
    };
  });

  afterEach(() => {
    vi.resetAllMocks();
    vi.clearAllMocks();
  });

  describe('updateCommunicationPreferences', () => {
    it('should succeed when API returns 200', async () => {
      const httpClientMock = mock<HttpClient>();
      httpClientMock.instrumentedFetch.mockResolvedValue(new Response(null, { status: 200 }));

      const repository = new DefaultProfileRepository(serverConfigMock, httpClientMock);

      const entity: UpdateCommunicationPreferenceRequestEntity = {
        BenefitApplication: {
          Applicant: {
            ClientIdentification: [
              {
                IdentificationID: '123456789',
                IdentificationCategoryText: 'Guid Primary Key',
              },
            ],
            PersonLanguage: [
              {
                CommunicationCategoryCode: {
                  ReferenceDataID: 'fr',
                },
                PreferredIndicator: true,
              },
            ],
            PreferredMethodCommunicationCode: {
              ReferenceDataID: 'mail',
            },
            PreferredMethodCommunicationGCCode: {
              ReferenceDataID: 'email',
            },
          },
        },
      };

      await expect(repository.updateCommunicationPreferences(entity)).resolves.toBeUndefined();

      expect(httpClientMock.instrumentedFetch).toHaveBeenCalledExactlyOnceWith(
        'http.client.interop-api.update-benefit-application.communication-preferences.posts',
        'https://api.example.com/dental-care/applicant-information/dts/v1/update-benefit-application',
        expect.objectContaining({
          proxyUrl: serverConfigMock.HTTP_PROXY_URL,
          method: 'POST',
          headers: expect.objectContaining({
            'Content-Type': 'application/json',
            'Ocp-Apim-Subscription-Key': 'SUBSCRIPTION_KEY',
          }),
          body: JSON.stringify(entity),
        }),
      );
    });

    it('should throw Error when API returns non-200', async () => {
      const httpClientMock = mock<HttpClient>();
      httpClientMock.instrumentedFetch.mockResolvedValue(new Response('error', { status: 500, statusText: 'Internal Server Error' }));

      const repository = new DefaultProfileRepository(serverConfigMock, httpClientMock);

      const entity: UpdateCommunicationPreferenceRequestEntity = {
        BenefitApplication: {
          Applicant: {
            ClientIdentification: [
              {
                IdentificationID: '123456789',
                IdentificationCategoryText: 'Guid Primary Key',
              },
            ],
            PersonLanguage: [
              {
                CommunicationCategoryCode: {
                  ReferenceDataID: 'fr',
                },
                PreferredIndicator: true,
              },
            ],
            PreferredMethodCommunicationCode: {
              ReferenceDataID: 'mail',
            },
            PreferredMethodCommunicationGCCode: {
              ReferenceDataID: 'email',
            },
          },
        },
      };

      await expect(repository.updateCommunicationPreferences(entity)).rejects.toMatchObject({
        errorCode: ErrorCodes.API_PROF_COMMUNICATION_PREFERENCES_UPDATE_FAILED,
        message: 'Communication preferences update failed.',
      });
    });
  });

  describe('updatePhoneNumbers', () => {
    it('should succeed when API returns 200', async () => {
      const httpClientMock = mock<HttpClient>();
      httpClientMock.instrumentedFetch.mockResolvedValue(new Response(null, { status: 200 }));

      const repository = new DefaultProfileRepository(serverConfigMock, httpClientMock);

      const entity: UpdatePhoneNumbersRequestEntity = {
        BenefitApplication: {
          Applicant: {
            ClientIdentification: [
              {
                IdentificationID: '123456789',
                IdentificationCategoryText: 'Guid Primary Key',
              },
            ],
            PersonContactInformation: [
              {
                TelephoneNumber: [
                  {
                    TelephoneNumberCategoryCode: {
                      ReferenceDataID: '555-555-1234',
                      ReferenceDataName: 'Primary',
                    },
                  },
                  {
                    TelephoneNumberCategoryCode: {
                      ReferenceDataID: '555-555-5678',
                      ReferenceDataName: 'Alternate',
                    },
                  },
                ],
              },
            ],
          },
        },
      };

      await expect(repository.updatePhoneNumbers(entity)).resolves.toBeUndefined();

      expect(httpClientMock.instrumentedFetch).toHaveBeenCalledExactlyOnceWith(
        'http.client.interop-api.update-benefit-application.phone-numbers.posts',
        'https://api.example.com/dental-care/applicant-information/dts/v1/update-benefit-application',
        expect.objectContaining({
          proxyUrl: serverConfigMock.HTTP_PROXY_URL,
          method: 'POST',
          headers: expect.objectContaining({
            'Content-Type': 'application/json',
            'Ocp-Apim-Subscription-Key': 'SUBSCRIPTION_KEY',
          }),
          body: JSON.stringify(entity),
        }),
      );
    });
    it('should throw Error when API returns non-200', async () => {
      const httpClientMock = mock<HttpClient>();
      httpClientMock.instrumentedFetch.mockResolvedValue(new Response('error', { status: 500, statusText: 'Internal Server Error' }));

      const repository = new DefaultProfileRepository(serverConfigMock, httpClientMock);
      const entity: UpdatePhoneNumbersRequestEntity = {
        BenefitApplication: {
          Applicant: {
            ClientIdentification: [
              {
                IdentificationID: '123456789',
                IdentificationCategoryText: 'Guid Primary Key',
              },
            ],
            PersonContactInformation: [
              {
                TelephoneNumber: [
                  {
                    TelephoneNumberCategoryCode: {
                      ReferenceDataID: '555-555-1234',
                      ReferenceDataName: 'Primary',
                    },
                  },
                  {
                    TelephoneNumberCategoryCode: {
                      ReferenceDataID: '555-555-5678',
                      ReferenceDataName: 'Alternate',
                    },
                  },
                ],
              },
            ],
          },
        },
      };

      await expect(repository.updatePhoneNumbers(entity)).rejects.toMatchObject({
        errorCode: ErrorCodes.API_PROF_PHONE_NUMBERS_UPDATE_FAILED,
        message: 'Phone numbers update failed.',
      });
    });
  });

  describe('updateEmailAddress', () => {
    it('should succeed when API returns 200', async () => {
      const httpClientMock = mock<HttpClient>();
      httpClientMock.instrumentedFetch.mockResolvedValue(new Response(null, { status: 200 }));

      const repository = new DefaultProfileRepository(serverConfigMock, httpClientMock);

      const entity: UpdateEmailAddressRequestEntity = {
        BenefitApplication: {
          Applicant: {
            ApplicantDetail: {
              ApplicantEmailVerifiedIndicator: true,
            },
            ClientIdentification: [
              {
                IdentificationID: '123456789',
                IdentificationCategoryText: 'Guid Primary Key',
              },
            ],
            PersonContactInformation: [
              {
                EmailAddress: [
                  {
                    EmailAddressID: 'user@example.com',
                  },
                ],
              },
            ],
          },
        },
      };

      await expect(repository.updateEmailAddress(entity)).resolves.toBeUndefined();

      expect(httpClientMock.instrumentedFetch).toHaveBeenCalledExactlyOnceWith(
        'http.client.interop-api.update-benefit-application.email-address.posts',
        'https://api.example.com/dental-care/applicant-information/dts/v1/update-benefit-application',
        expect.objectContaining({
          proxyUrl: serverConfigMock.HTTP_PROXY_URL,
          method: 'POST',
          headers: expect.objectContaining({
            'Content-Type': 'application/json',
            'Ocp-Apim-Subscription-Key': 'SUBSCRIPTION_KEY',
          }),
          body: JSON.stringify(entity),
        }),
      );
    });
    it('should throw Error when API returns non-200', async () => {
      const httpClientMock = mock<HttpClient>();
      httpClientMock.instrumentedFetch.mockResolvedValue(new Response('error', { status: 500, statusText: 'Internal Server Error' }));

      const repository = new DefaultProfileRepository(serverConfigMock, httpClientMock);
      const entity: UpdateEmailAddressRequestEntity = {
        BenefitApplication: {
          Applicant: {
            ApplicantDetail: {
              ApplicantEmailVerifiedIndicator: true,
            },
            ClientIdentification: [
              {
                IdentificationID: '123456789',
                IdentificationCategoryText: 'Guid Primary Key',
              },
            ],
            PersonContactInformation: [
              {
                EmailAddress: [
                  {
                    EmailAddressID: 'user@example.com',
                  },
                ],
              },
            ],
          },
        },
      };

      await expect(repository.updateEmailAddress(entity)).rejects.toMatchObject({
        errorCode: ErrorCodes.API_PROF_EMAIL_ADDRESS_UPDATE_FAILED,
        message: 'Email address update failed.',
      });
    });
  });

  describe('updateDentalBenefits', () => {
    it('should succeed when API returns 200', async () => {
      const httpClientMock = mock<HttpClient>();
      httpClientMock.instrumentedFetch.mockResolvedValue(new Response(null, { status: 200 }));

      const repository = new DefaultProfileRepository(serverConfigMock, httpClientMock);

      const entity: UpdateDentalBenefitsRequestEntity = {
        BenefitApplication: {
          Applicant: {
            ApplicantDetail: {
              InsurancePlan: [
                {
                  InsurancePlanFederalIdentification: { IdentificationID: 'FEDERAL-PLAN-001' },
                  InsurancePlanProvincialIdentification: { IdentificationID: 'PROVINCIAL-PLAN-002' },
                },
              ],
            },
            ClientIdentification: [
              {
                IdentificationID: '123456789',
                IdentificationCategoryText: 'Guid Primary Key',
              },
            ],
          },
        },
      };

      await expect(repository.updateDentalBenefits(entity)).resolves.toBeUndefined();

      expect(httpClientMock.instrumentedFetch).toHaveBeenCalledExactlyOnceWith(
        'http.client.interop-api.update-benefit-application.dental-benefits.posts',
        'https://api.example.com/dental-care/applicant-information/dts/v1/update-benefit-application',
        expect.objectContaining({
          proxyUrl: serverConfigMock.HTTP_PROXY_URL,
          method: 'POST',
          headers: expect.objectContaining({
            'Content-Type': 'application/json',
            'Ocp-Apim-Subscription-Key': 'SUBSCRIPTION_KEY',
          }),
          body: JSON.stringify(entity),
        }),
      );
    });
    it('should throw Error when API returns non-200', async () => {
      const httpClientMock = mock<HttpClient>();
      httpClientMock.instrumentedFetch.mockResolvedValue(new Response('error', { status: 500, statusText: 'Internal Server Error' }));

      const repository = new DefaultProfileRepository(serverConfigMock, httpClientMock);
      const entity: UpdateDentalBenefitsRequestEntity = {
        BenefitApplication: {
          Applicant: {
            ApplicantDetail: {
              InsurancePlan: [
                {
                  InsurancePlanFederalIdentification: { IdentificationID: 'FEDERAL-PLAN-001' },
                  InsurancePlanProvincialIdentification: { IdentificationID: 'PROVINCIAL-PLAN-002' },
                },
              ],
            },
            ClientIdentification: [
              {
                IdentificationID: '123456789',
                IdentificationCategoryText: 'Guid Primary Key',
              },
            ],
          },
        },
      };

      await expect(repository.updateDentalBenefits(entity)).rejects.toMatchObject({
        errorCode: ErrorCodes.API_PROF_DENTAL_BENEFITS_UPDATE_FAILED,
        message: 'Dental benefits update failed.',
      });
    });
  });

  describe('updateAddresses', () => {
    it('should succeed when API returns 200', async () => {
      const httpClientMock = mock<HttpClient>();
      httpClientMock.instrumentedFetch.mockResolvedValue(new Response(null, { status: 200 }));

      const repository = new DefaultProfileRepository(serverConfigMock, httpClientMock);

      const entity: UpdateAddressRequestEntity = {
        BenefitApplication: {
          Applicant: {
            ClientIdentification: [
              {
                IdentificationID: '123456789',
                IdentificationCategoryText: 'Guid Primary Key',
              },
            ],
            MailingSameAsHomeIndicator: false,
            PersonContactInformation: [
              {
                Address: [
                  {
                    AddressCategoryCode: {
                      ReferenceDataName: 'Mailing',
                    },
                    AddressCityName: 'Mailing City',
                    AddressCountry: {
                      CountryCode: {
                        ReferenceDataID: 'USA',
                      },
                    },
                    AddressPostalCode: '90210',
                    AddressProvince: {
                      ProvinceCode: {
                        ReferenceDataID: 'LA',
                      },
                    },
                    AddressSecondaryUnitText: '',
                    AddressStreet: {
                      StreetName: '298 Fake Street',
                    },
                  },
                  {
                    AddressCategoryCode: {
                      ReferenceDataName: 'Home',
                    },
                    AddressCityName: 'Home City',
                    AddressCountry: {
                      CountryCode: {
                        ReferenceDataID: 'CAN',
                      },
                    },
                    AddressPostalCode: 'H0H 0H0',
                    AddressProvince: {
                      ProvinceCode: {
                        ReferenceDataID: 'ON',
                      },
                    },
                    AddressSecondaryUnitText: '',
                    AddressStreet: {
                      StreetName: '123 Fake Street',
                    },
                  },
                ],
              },
            ],
          },
        },
      };

      await expect(repository.updateAddresses(entity)).resolves.toBeUndefined();

      expect(httpClientMock.instrumentedFetch).toHaveBeenCalledExactlyOnceWith(
        'http.client.interop-api.update-benefit-application.mailing-and-home-addresses.posts',
        'https://api.example.com/dental-care/applicant-information/dts/v1/update-benefit-application',
        expect.objectContaining({
          proxyUrl: serverConfigMock.HTTP_PROXY_URL,
          method: 'POST',
          headers: expect.objectContaining({
            'Content-Type': 'application/json',
            'Ocp-Apim-Subscription-Key': 'SUBSCRIPTION_KEY',
          }),
          body: JSON.stringify(entity),
        }),
      );
    });
  });
  it('should throw Error when API returns non-200', async () => {
    const httpClientMock = mock<HttpClient>();
    httpClientMock.instrumentedFetch.mockResolvedValue(new Response('error', { status: 500, statusText: 'Internal Server Error' }));

    const repository = new DefaultProfileRepository(serverConfigMock, httpClientMock);
    const entity: UpdateAddressRequestEntity = {
      BenefitApplication: {
        Applicant: {
          ClientIdentification: [
            {
              IdentificationID: '123456789',
              IdentificationCategoryText: 'Guid Primary Key',
            },
          ],
          MailingSameAsHomeIndicator: false,
          PersonContactInformation: [
            {
              Address: [
                {
                  AddressCategoryCode: {
                    ReferenceDataName: 'Mailing',
                  },
                  AddressCityName: 'Mailing City',
                  AddressCountry: {
                    CountryCode: {
                      ReferenceDataID: 'USA',
                    },
                  },
                  AddressPostalCode: '90210',
                  AddressProvince: {
                    ProvinceCode: {
                      ReferenceDataID: 'LA',
                    },
                  },
                  AddressSecondaryUnitText: '',
                  AddressStreet: {
                    StreetName: '298 Fake Street',
                  },
                },
                {
                  AddressCategoryCode: {
                    ReferenceDataName: 'Home',
                  },
                  AddressCityName: 'Home City',
                  AddressCountry: {
                    CountryCode: {
                      ReferenceDataID: 'CAN',
                    },
                  },
                  AddressPostalCode: 'H0H 0H0',
                  AddressProvince: {
                    ProvinceCode: {
                      ReferenceDataID: 'ON',
                    },
                  },
                  AddressSecondaryUnitText: '',
                  AddressStreet: {
                    StreetName: '123 Fake Street',
                  },
                },
              ],
            },
          ],
        },
      },
    };
    await expect(repository.updateAddresses(entity)).rejects.toMatchObject({
      errorCode: ErrorCodes.API_PROF_ADDRESSES_UPDATE_FAILED,
      message: 'Mailing and home addresses update failed.',
    });
  });
});
