import type { Locator } from '@playwright/test';

import { ApplicationPage } from './application-page';
import type { PartnerInformation, PersonalInformation, TypeOfApplication } from './application-page';

export class PublicApplicationRenewal extends ApplicationPage {
  readonly basePath = '/en/application';

  get accountNotFoundAlert(): Locator {
    return this.main.getByRole('alert').filter({ hasText: "We couldn't find your Canadian Dental Care Plan (CDCP) account" });
  }

  protected override async selectAdditionalCommunicationPreferences() {
    await this.main.getByRole('radiogroup', { name: 'How would you like us to communicate with you?' }).getByRole('radio', { name: 'By mail', exact: true }).check();
  }

  async startEntry(typeOfApplication: TypeOfApplication) {
    await this.start();
    await this.acceptTermsAndConditions();
    await this.confirmTaxFiling();
    await this.goToYourApplication();
    await this.selectTypeOfApplication(typeOfApplication);
  }

  async startFlow(typeOfApplication: TypeOfApplication, applicant: PersonalInformation) {
    await this.startEntry(typeOfApplication);
    await this.enterPersonalInformation(applicant);
    await this.startApplication();
  }

  async completeAdultSections(maritalStatus: 'Single' | 'Married', partner?: PartnerInformation) {
    await this.expectHeading('Your marital status');
    await this.addMaritalStatus(maritalStatus, partner);
    await this.expectHeading('Your marital status');
    await this.next();

    await this.expectHeading('Your contact information');
    await this.addContactInformation();
    await this.expectHeading('Your contact information');
    await this.next();

    await this.expectHeading('Your access to dental insurance or coverage');
    await this.addDentalInsurance();
    await this.addGovernmentDentalBenefits();
    await this.expectHeading('Your access to dental insurance or coverage');
  }

  async completeParentOrGuardianSections(maritalStatus: 'Single' | 'Married' = 'Single', partner?: PartnerInformation) {
    await this.expectHeading('Parent or legal guardian information');
    await this.addMaritalStatus(maritalStatus, partner);
    await this.expectHeading('Parent or legal guardian information');
    await this.addContactInformation();
    await this.expectHeading('Parent or legal guardian information');
    await this.next();
  }
}
