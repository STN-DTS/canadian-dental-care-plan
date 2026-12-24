import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { ApplicantDto } from '~/.server/domain/dtos';
import type { ApplicantResponseEntity } from '~/.server/domain/entities';
import { DefaultApplicantDtoMapper } from '~/.server/domain/mappers/applicant-dto-mapper';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';

describe('DefaultApplicantDtoMapper', () => {
  describe('mapApplicantResponseEntityToApplicantDto', () => {
    const mapper = new DefaultApplicantDtoMapper();

    const mockBaseEntity: ApplicantResponseEntity = {
      BenefitApplication: {
        Applicant: {
          ApplicantCategoryCode: { ReferenceDataID: 'SomeCategory' },
          ClientIdentification: [
            { IdentificationCategoryText: 'Client ID', IdentificationID: '12345' },
            { IdentificationCategoryText: 'Client Number', IdentificationID: '67890' },
          ],
          PersonBirthDate: { date: '1990-01-01' },
          PersonContactInformation: [
            {
              Address: [
                {
                  AddressCategoryCode: { ReferenceDataName: 'Mailing' },
                  AddressCityName: 'Mailing City',
                  AddressCountry: { CountryCode: { ReferenceDataID: 'US' } },
                  AddressPostalCode: '12345',
                  AddressStreet: { StreetName: '456 Main St' },
                  AddressProvince: { ProvinceCode: { ReferenceDataID: 'NY' } },
                  AddressSecondaryUnitText: 'Unit 2',
                },
                {
                  AddressCategoryCode: { ReferenceDataName: 'Home' },
                  AddressCityName: 'Home City',
                  AddressCountry: { CountryCode: { ReferenceDataID: 'CA' } },
                  AddressPostalCode: 'A1A1A1',
                  AddressStreet: { StreetName: '123 Main St' },
                  AddressProvince: { ProvinceCode: { ReferenceDataID: 'ON' } },
                  AddressSecondaryUnitText: 'Unit 1',
                },
              ],
              EmailAddress: [{ EmailAddressID: 'john.doe@example.com' }],
              TelephoneNumber: [
                {
                  FullTelephoneNumber: { TelephoneNumberFullID: '123-456-7890' },
                  TelephoneNumberCategoryCode: { ReferenceDataName: 'Primary' },
                },
                {
                  FullTelephoneNumber: { TelephoneNumberFullID: '123-456-7891' },
                  TelephoneNumberCategoryCode: { ReferenceDataName: 'Alternate' },
                },
              ],
            },
          ],
          PersonMaritalStatus: {
            StatusCode: {
              ReferenceDataID: 'Single',
            },
          },
          PersonName: [
            {
              PersonGivenName: ['John'],
              PersonSurName: 'Doe',
            },
          ],
          PersonSINIdentification: { IdentificationID: '123456789' },
          PersonLanguage: [
            {
              CommunicationCategoryCode: {
                ReferenceDataID: 'EN',
              },
              PreferredIndicator: true,
            },
          ],
          PreferredMethodCommunicationCode: {
            ReferenceDataID: 'Email',
          },
          PreferredMethodCommunicationGCCode: {
            ReferenceDataID: 'Digital',
          },
        },
      },
    };

    it('should successfully map valid ApplicantResponseEntity to ApplicantDto', () => {
      const result = mapper.mapApplicantResponseEntityToApplicantDto(mockBaseEntity);
      expect(result).toEqual<ApplicantDto>({
        applicantType: 'SomeCategory',
        clientId: '12345',
        clientNumber: '67890',
        communicationPreferences: {
          preferredLanguage: 'EN',
          preferredMethodGovernmentOfCanada: 'Digital',
          preferredMethodSunLife: 'Email',
        },
        contactInformation: {
          email: 'john.doe@example.com',
          homeAddress: {
            address: '123 Main St',
            apartment: 'Unit 1',
            city: 'Home City',
            country: 'CA',
            postalCode: 'A1A1A1',
            province: 'ON',
          },
          mailingAddress: {
            address: '456 Main St',
            apartment: 'Unit 2',
            city: 'Mailing City',
            country: 'US',
            postalCode: '12345',
            province: 'NY',
          },
          phoneNumber: '123-456-7890',
          phoneNumberAlt: '123-456-7891',
        },
        dateOfBirth: '1990-01-01',
        firstName: 'John',
        lastName: 'Doe',
        maritalStatus: 'Single',
        socialInsuranceNumber: '123456789',
      });
    });

    it('should map an empty ApplicantCategoryCode to an undefined applicantType', () => {
      const mockEntity: ApplicantResponseEntity = {
        BenefitApplication: {
          Applicant: {
            ...mockBaseEntity.BenefitApplication.Applicant,
            ApplicantCategoryCode: {},
          },
        },
      };

      const result = mapper.mapApplicantResponseEntityToApplicantDto(mockEntity);

      expect(result.applicantType).toBeUndefined();
    });

    it('should map an uncategorized applicant with sparse contact information', () => {
      const logger = mock<Logger>();
      vi.mocked(createLogger).mockReturnValue(logger);
      const sparseMapper = new DefaultApplicantDtoMapper();
      const sparseEntity: ApplicantResponseEntity = {
        BenefitApplication: {
          Applicant: {
            ApplicantCategoryCode: {},
            ClientIdentification: [
              { IdentificationID: 'b2060828-c6a7-f111-aaad-7c1e5240aa47', IdentificationCategoryText: 'Client ID' },
              { IdentificationID: '22014908272', IdentificationCategoryText: 'Client Number' },
            ],
            PersonBirthDate: { date: '1982-02-18' },
            PersonContactInformation: [
              {
                Address: [
                  {
                    AddressCategoryCode: { ReferenceDataName: 'Mailing' },
                    AddressCountry: { CountryCode: {} },
                    AddressProvince: { ProvinceCode: {} },
                    AddressStreet: {},
                  },
                  {
                    AddressCategoryCode: { ReferenceDataName: 'Home' },
                    AddressCountry: { CountryCode: {} },
                    AddressProvince: { ProvinceCode: {} },
                    AddressStreet: {},
                  },
                ],
                EmailAddress: [],
                TelephoneNumber: [
                  { FullTelephoneNumber: {}, TelephoneNumberCategoryCode: { ReferenceDataName: 'Primary' } },
                  { FullTelephoneNumber: {}, TelephoneNumberCategoryCode: { ReferenceDataName: 'Alternate' } },
                ],
              },
            ],
            PersonLanguage: [],
            PersonMaritalStatus: { StatusCode: {} },
            PersonName: [{ PersonGivenName: ['RYAN'], PersonSurName: 'COREY' }],
            PersonSINIdentification: { IdentificationID: '794459701' },
            PreferredMethodCommunicationCode: {},
            PreferredMethodCommunicationGCCode: {},
          },
        },
      };

      expect(sparseMapper.mapApplicantResponseEntityToApplicantDto(sparseEntity)).toEqual<ApplicantDto>({
        applicantType: undefined,
        clientId: 'b2060828-c6a7-f111-aaad-7c1e5240aa47',
        clientNumber: '22014908272',
        communicationPreferences: {
          preferredLanguage: undefined,
          preferredMethodGovernmentOfCanada: undefined,
          preferredMethodSunLife: undefined,
        },
        contactInformation: {
          email: undefined,
          homeAddress: undefined,
          mailingAddress: undefined,
          phoneNumber: undefined,
          phoneNumberAlt: undefined,
        },
        dateOfBirth: '1982-02-18',
        firstName: 'RYAN',
        lastName: 'COREY',
        maritalStatus: undefined,
        socialInsuranceNumber: '794459701',
      });
      expect(logger.debug).toHaveBeenCalledWith('Home address is missing required fields; omitting home address from response', { 'cdcp.client.id': 'b2060828-c6a7-f111-aaad-7c1e5240aa47' });
      expect(logger.debug).toHaveBeenCalledWith('Mailing address is missing required fields; omitting mailing address from response', { 'cdcp.client.id': 'b2060828-c6a7-f111-aaad-7c1e5240aa47' });
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it('should throw error when clientId is not found', () => {
      const mockEntity: ApplicantResponseEntity = {
        BenefitApplication: {
          Applicant: {
            ...mockBaseEntity.BenefitApplication.Applicant,
            ClientIdentification: [{ IdentificationCategoryText: 'Client Number', IdentificationID: '67890' }],
          },
        },
      };

      expect(() => mapper.mapApplicantResponseEntityToApplicantDto(mockEntity)).toThrow('Expected clientId to be defined');
    });

    it('should throw error when clientNumber is not found', () => {
      const mockEntity: ApplicantResponseEntity = {
        BenefitApplication: {
          Applicant: {
            ...mockBaseEntity.BenefitApplication.Applicant,
            ClientIdentification: [{ IdentificationCategoryText: 'Client ID', IdentificationID: '12345' }],
          },
        },
      };

      expect(() => mapper.mapApplicantResponseEntityToApplicantDto(mockEntity)).toThrow('Expected clientNumber to be defined');
    });

    it.each([
      { description: 'PersonGivenName is empty', personGivenName: [] },
      { description: 'PersonGivenName is omitted', personGivenName: undefined },
      { description: 'PersonGivenName contains null', personGivenName: [null] },
      { description: 'PersonGivenName contains whitespace', personGivenName: ['   '] },
    ])('should omit firstName when $description', ({ personGivenName }) => {
      const mockEntity: ApplicantResponseEntity = {
        BenefitApplication: {
          Applicant: {
            ...mockBaseEntity.BenefitApplication.Applicant,
            PersonName: [{ PersonGivenName: personGivenName, PersonSurName: 'Doe' }],
          },
        },
      };

      const result = mapper.mapApplicantResponseEntityToApplicantDto(mockEntity);

      expect(result.firstName).toBeUndefined();
      expect(result.lastName).toBe('Doe');
    });

    it.each([
      { description: 'PersonSurName is undefined', personSurName: undefined },
      { description: 'PersonSurName is null', personSurName: null },
      { description: 'PersonSurName is whitespace', personSurName: '   ' },
    ])('should omit lastName when $description', ({ personSurName }) => {
      const mockEntity: ApplicantResponseEntity = {
        BenefitApplication: {
          Applicant: {
            ...mockBaseEntity.BenefitApplication.Applicant,
            PersonName: [{ PersonGivenName: ['John'], PersonSurName: personSurName }],
          },
        },
      };

      const result = mapper.mapApplicantResponseEntityToApplicantDto(mockEntity);

      expect(result.firstName).toBe('John');
      expect(result.lastName).toBeUndefined();
    });

    it('should omit firstName and lastName when PersonName array is empty', () => {
      const mockEntity: ApplicantResponseEntity = {
        BenefitApplication: {
          Applicant: {
            ...mockBaseEntity.BenefitApplication.Applicant,
            PersonName: [],
          },
        },
      };

      const result = mapper.mapApplicantResponseEntityToApplicantDto(mockEntity);

      expect(result.firstName).toBeUndefined();
      expect(result.lastName).toBeUndefined();
    });
  });
});
