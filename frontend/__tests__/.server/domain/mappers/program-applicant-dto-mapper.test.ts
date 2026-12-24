import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { ApplicantResponseEntity } from '~/.server/domain/entities';
import { DefaultProgramApplicantDtoMapper } from '~/.server/domain/mappers/program-applicant-dto-mapper';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';

describe('DefaultProgramApplicantDtoMapper', () => {
  const mapper = new DefaultProgramApplicantDtoMapper();
  const entity: ApplicantResponseEntity = {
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
                AddressCityName: 'Ottawa',
                AddressCountry: { CountryCode: { ReferenceDataID: 'CA' } },
                AddressProvince: { ProvinceCode: { ReferenceDataID: 'ON' } },
                AddressStreet: { StreetName: '123 Main St' },
              },
            ],
            EmailAddress: [],
            TelephoneNumber: [],
          },
        ],
        PersonName: [{ PersonGivenName: ['John'], PersonSurName: 'Doe' }],
        PersonLanguage: [],
      },
    },
  };

  it('maps a complete program applicant', () => {
    const logger = mock<Logger>();
    vi.mocked(createLogger).mockReturnValue(logger);
    const testMapper = new DefaultProgramApplicantDtoMapper();

    expect(testMapper.mapApplicantResponseEntityToProgramApplicantDto(entity)).toMatchObject({
      applicantType: 'SomeCategory',
      clientId: '12345',
      clientNumber: '67890',
      contactInformation: {
        mailingAddress: {
          address: '123 Main St',
          city: 'Ottawa',
          country: 'CA',
        },
      },
    });
    expect(logger.debug).toHaveBeenCalledWith('Home address is missing required fields; omitting home address from response');
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('rejects an applicant without an applicant category', () => {
    const uncategorizedEntity: ApplicantResponseEntity = {
      BenefitApplication: {
        Applicant: { ...entity.BenefitApplication.Applicant, ApplicantCategoryCode: {} },
      },
    };

    expect(() => mapper.mapApplicantResponseEntityToProgramApplicantDto(uncategorizedEntity)).toThrow('Expected applicant.ApplicantCategoryCode.ReferenceDataID to be defined');
  });

  it('retains strict mailing address validation', () => {
    const missingMailingAddressEntity: ApplicantResponseEntity = {
      BenefitApplication: {
        Applicant: { ...entity.BenefitApplication.Applicant, PersonContactInformation: [] },
      },
    };

    expect(() => mapper.mapApplicantResponseEntityToProgramApplicantDto(missingMailingAddressEntity)).toThrow('Applicant response address lacks fields.');
  });

  it('retains strict firstName and lastName validation', () => {
    const missingFirstNameEntity: ApplicantResponseEntity = {
      BenefitApplication: {
        Applicant: { ...entity.BenefitApplication.Applicant, PersonName: [{ PersonGivenName: [], PersonSurName: 'Doe' }] },
      },
    };
    const missingLastNameEntity: ApplicantResponseEntity = {
      BenefitApplication: {
        Applicant: { ...entity.BenefitApplication.Applicant, PersonName: [{ PersonGivenName: ['John'], PersonSurName: null }] },
      },
    };

    expect(() => mapper.mapApplicantResponseEntityToProgramApplicantDto(missingFirstNameEntity)).toThrow('Expected applicant.PersonName[0].PersonGivenName[0] to be defined');
    expect(() => mapper.mapApplicantResponseEntityToProgramApplicantDto(missingLastNameEntity)).toThrow('Expected applicant.PersonName[0].PersonSurName to be defined');
  });
});
