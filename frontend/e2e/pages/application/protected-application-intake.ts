import { ApplicationPage } from './application-page';
import type { PartnerInformation, PersonalInformation, TypeOfApplication } from './application-page';

export class ProtectedApplicationIntake extends ApplicationPage {
  readonly basePath = '/en/protected/application';

  async startFlow(typeOfApplication: TypeOfApplication, applicant: PersonalInformation) {
    await this.start();
    await this.acceptTermsAndConditions();
    await this.confirmTaxFiling();
    await this.goToYourApplication();
    await this.selectTypeOfApplication(typeOfApplication);
    await this.enterPersonalInformation(applicant);
    await this.startApplication();
  }

  async completeMaritalStatusSection(maritalStatus: 'Single' | 'Married' = 'Single', partner?: PartnerInformation) {
    await this.expectHeading('Your marital status');
    await this.addMaritalStatus(maritalStatus, partner);
    await this.expectHeading('Your marital status');
    await this.next();
  }

  async completeDentalInsuranceSection() {
    await this.expectHeading('Your access to dental insurance or coverage');
    await this.addDentalInsurance();
    await this.addGovernmentDentalBenefits();
    await this.expectHeading('Your access to dental insurance or coverage');
  }

  async completeAdultSections(email: string, maritalStatus: 'Single' | 'Married' = 'Single', partner?: PartnerInformation) {
    await this.completeMaritalStatusSection(maritalStatus, partner);

    await this.expectHeading('Your contact information');
    await this.addContactInformation();
    await this.expectHeading('Your contact information');
    await this.addVerifiedEmailAddress(email);
    await this.expectHeading('Your contact information');
    await this.next();

    await this.completeDentalInsuranceSection();
  }

  async completeParentOrGuardianSections(email: string, maritalStatus: 'Single' | 'Married' = 'Single', partner?: PartnerInformation) {
    await this.expectHeading('Parent or legal guardian information');
    await this.addMaritalStatus(maritalStatus, partner);
    await this.expectHeading('Parent or legal guardian information');
    await this.addContactInformation();
    await this.expectHeading('Parent or legal guardian information');
    await this.addVerifiedEmailAddress(email);
    await this.expectHeading('Parent or legal guardian information');
    await this.next();
  }
}
