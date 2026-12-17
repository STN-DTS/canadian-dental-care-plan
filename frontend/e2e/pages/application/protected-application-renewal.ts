import { expect } from '@playwright/test';

import { ApplicationPage } from './application-page';

export type OnFileAction = 'unchanged' | 'update';

export class ProtectedApplicationRenewal extends ApplicationPage {
  readonly basePath = '/en/protected/application';

  /** Confirms on-file information; waits for the button to go away so the next submission does not cancel it. */
  async confirmUnchanged(name: string) {
    await this.clickButton(name);
    await expect(this.main.getByRole('button', { name, exact: true })).toBeHidden();
  }

  async selectRenewalMembers(memberNames: readonly string[]) {
    await this.next();
    await this.expectHeading('Renew your Canadian Dental Care Plan benefits');
    await this.clickLink('Select member(s)');
    await this.expectHeading('Renewal selection');

    for (const memberName of memberNames) {
      // eslint-disable-next-line no-await-in-loop -- Concurrent pointer actions on one page can interleave.
      await this.main.getByRole('checkbox', { name: memberName, exact: true }).check();
    }

    await this.save();
    await this.expectHeading('Renew your Canadian Dental Care Plan benefits');
  }

  async startFlow(memberNames: readonly string[]) {
    await this.start();
    await this.acceptTermsAndConditions();
    await this.confirmTaxFiling();
    await this.selectRenewalMembers(memberNames);
    await this.startApplication();
  }

  async updatePhoneNumber(phoneNumber: string, hubHeading: string) {
    await this.clickLink('Update my phone number');
    await this.expectHeading('Phone number');
    await this.main.getByRole('textbox', { name: 'Phone number', exact: true }).fill(phoneNumber);
    await this.save();
    await this.expectHeading(hubHeading);
    await expect(this.main.getByRole('button', { name: 'My phone number has not changed' })).toBeHidden();
  }

  async confirmContactInformation(hubHeading: string, email: string, phoneNumber: OnFileAction = 'unchanged') {
    await this.expectHeading(hubHeading);

    if (phoneNumber === 'update') {
      await this.updatePhoneNumber('800-622-6232', hubHeading);
    } else {
      await this.confirmUnchanged('My phone number has not changed');
    }

    await this.confirmUnchanged('My mailing and home address has not changed');
    await this.addCommunicationPreferences();
    await this.expectHeading(hubHeading);
    await this.addVerifiedEmailAddress(email);
    await this.expectHeading(hubHeading);
  }

  async completeAdultSections(email: string, onFileAction: OnFileAction = 'unchanged') {
    await this.expectHeading('Your marital status');
    await this.next();
    await this.expectHeading('Your marital status');
    await expect(this.main.getByText('You must complete the "Marital status" section before continuing.').first()).toBeVisible();
    await this.addMaritalStatus('Single');
    await this.expectHeading('Your marital status');
    await this.next();

    await this.confirmContactInformation('Your contact information', email, onFileAction);
    await this.next();

    await this.expectHeading('Your access to dental insurance or coverage');
    await this.addDentalInsurance();
    await this.expectHeading('Your access to dental insurance or coverage');

    if (onFileAction === 'update') {
      await this.clickLink('Update my access to government dental benefits');
      await this.answerNoGovernmentDentalBenefits();
    } else {
      await this.confirmUnchanged('My access to government dental benefits has not changed');
    }

    await this.expectHeading('Your access to dental insurance or coverage');
  }

  async addChildParentOrGuardian() {
    await this.clickNextChildAddAnswer();
    await this.expectHeading('Parent or legal guardian');
    await this.main.getByRole('radio', { name: 'Yes', exact: true }).check();
    await this.save();
    await this.expectHeading("Your child(ren)'s application");
  }

  async completeChildSections() {
    await this.expectHeading("Your child(ren)'s application");
    await this.addChildParentOrGuardian();
    await this.addChildDentalInsurance();
    await this.confirmUnchanged("My child's access to government dental benefits has not changed");
    await this.expectHeading("Your child(ren)'s application");
  }
}
