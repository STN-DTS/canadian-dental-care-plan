import { ApplicationPage } from './application-page';
import type { PartnerInformation, PersonalInformation, TypeOfApplication } from './application-page';

export class PublicApplicationIntake extends ApplicationPage {
  readonly basePath = '/en/application';

  protected override async selectAdditionalCommunicationPreferences() {
    await this.main.getByRole('radiogroup', { name: 'How would you like us to communicate with you?' }).getByRole('radio', { name: 'By mail', exact: true }).check();
  }

  async startFlow(typeOfApplication: TypeOfApplication, applicant: PersonalInformation) {
    await this.start();
    await this.acceptTermsAndConditions();
    await this.confirmTaxFiling();
    await this.goToYourApplication();
    await this.selectTypeOfApplication(typeOfApplication);
    await this.enterPersonalInformation(applicant);
    await this.startApplication();
  }

  async completeAdultSections(maritalStatus: 'Single' | 'Married' = 'Single', partner?: PartnerInformation) {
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
