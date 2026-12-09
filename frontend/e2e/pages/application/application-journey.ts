import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';

import { BasePage } from '../base-page';

export type Channel = 'public' | 'protected';

export type DateOfBirth = { year: string; month: string; day: string };

export type PersonalInformation = {
  memberId?: string;
  firstName: string;
  lastName: string;
  dateOfBirth: DateOfBirth;
  socialInsuranceNumber: string;
};

export type ChildInformation = {
  memberId?: string;
  firstName: string;
  lastName: string;
  dateOfBirth: DateOfBirth;
  socialInsuranceNumber?: string;
};

export type TypeOfApplication = 'adult' | 'children' | 'family';

const typeOfApplicationOptions = {
  adult: 'I am applying for myself',
  children: 'I am applying for my child(ren)',
  family: 'I am applying for myself and my child(ren)',
} as const satisfies Record<TypeOfApplication, string>;

/**
 * Drives the hub-and-spoke application pages shared by the public and protected channels.
 */
export class ApplicationJourney extends BasePage {
  readonly channel: Channel;

  constructor(page: Page, channel: Channel) {
    super(page);
    this.channel = channel;
  }

  get main(): Locator {
    return this.page.getByRole('main');
  }

  get basePath(): string {
    return this.channel === 'public' ? '/en/application' : '/en/protected/application';
  }

  async expectHeading(name: string | RegExp) {
    await expect(this.page.getByRole('heading', { level: 1, name })).toBeVisible();
    await this.waitForHydration();
  }

  async clickLink(name: string | RegExp) {
    await this.main.getByRole('link', { name, exact: typeof name === 'string' }).click();
  }

  async clickButton(name: string | RegExp) {
    const button = this.main.getByRole('button', { name, exact: typeof name === 'string' });
    await expect(button).toBeEnabled();
    await button.click();
  }

  async save() {
    await this.clickButton('Save');
  }

  /** Confirms on-file information; waits for the button to go away so the next submission does not cancel it. */
  async confirmUnchanged(name: string) {
    await this.clickButton(name);
    await expect(this.main.getByRole('button', { name, exact: true })).toBeHidden();
  }

  /** The hub navigation link's accessible name is "Next" followed by the next section's label. */
  get nextLink(): Locator {
    return this.main.getByRole('link', { name: /^Next / });
  }

  async next(name?: string) {
    await (name === undefined ? this.nextLink.click() : this.clickLink(`Next ${name}`));
  }

  async start() {
    await this.page.goto(this.basePath);
    await expect(this.page).toHaveURL(/\/eligibility-requirements$/);
    await this.expectHeading('Before you start your application');
  }

  async acceptTermsAndConditions() {
    await this.clickLink('Agree to the terms and conditions of use and privacy statement');
    await this.expectHeading('Terms and conditions of use and privacy notice statement');
    await this.main.getByRole('checkbox', { name: 'I have read, understood and agree to the Terms and Conditions.' }).check();
    await this.main.getByRole('checkbox', { name: 'I have read, understood and agree with the Privacy Notice Statement.' }).check();
    await this.main.getByRole('checkbox', { name: 'I consent to the sharing of the personal information provided.' }).check();
    await this.clickButton('Continue');
    await this.expectHeading('Before you start your application');
  }

  async confirmTaxFiling() {
    await this.clickLink('Confirm tax filing');
    await this.expectHeading('Tax filing');
    await this.main.getByRole('radio', { name: 'Yes' }).check();
    await this.save();
    await this.expectHeading('Before you start your application');
  }

  async goToYourApplication() {
    await this.next('Your application');
    await this.expectHeading('Your application');
  }

  async selectTypeOfApplication(typeOfApplication: TypeOfApplication) {
    await this.clickLink('Add type of application');
    await this.expectHeading('Type of application');
    await this.main.getByRole('radio', { name: typeOfApplicationOptions[typeOfApplication], exact: true }).check();
    await this.save();
    await this.expectHeading('Your application');
  }

  async fillDateOfBirth(group: Locator, dateOfBirth: DateOfBirth) {
    await group.getByRole('textbox', { name: 'Year (YYYY)' }).fill(dateOfBirth.year);
    await group.getByRole('combobox', { name: 'Month' }).selectOption(dateOfBirth.month);
    await group.getByRole('textbox', { name: 'Day (DD)' }).fill(dateOfBirth.day);
  }

  async enterPersonalInformation(personalInformation: PersonalInformation) {
    await this.clickLink('Add personal information');
    await this.expectHeading('Personal information');

    if (personalInformation.memberId !== undefined) {
      await this.main.getByRole('textbox', { name: 'Member ID' }).fill(personalInformation.memberId);
    }

    await this.main.getByRole('textbox', { name: 'First name' }).fill(personalInformation.firstName);
    await this.main.getByRole('textbox', { name: 'Last name' }).fill(personalInformation.lastName);
    await this.fillDateOfBirth(this.main.getByRole('group', { name: 'Date of birth' }), personalInformation.dateOfBirth);
    await this.main.getByRole('textbox', { name: 'Social Insurance Number (SIN)' }).fill(personalInformation.socialInsuranceNumber);
    await this.save();
    await this.expectHeading('Your application');
  }

  async startApplication() {
    await this.next('Application');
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

  async addMaritalStatus(maritalStatus: 'Single' | 'Married', partner?: { socialInsuranceNumber: string; yearOfBirth: string }) {
    await this.clickLink('Add marital status');
    await this.expectHeading('Marital status');
    await this.main.getByRole('radio', { name: maritalStatus, exact: true }).check();

    if (partner) {
      await this.main.getByRole('textbox', { name: 'Social Insurance Number (SIN)' }).fill(partner.socialInsuranceNumber);
      await this.main.getByRole('textbox', { name: 'Year of birth' }).fill(partner.yearOfBirth);
      await this.main.getByRole('checkbox', { name: 'I confirm that my spouse or common-law partner has agreed to share their personal information.' }).check();
    }

    await this.save();
  }

  async addPhoneNumber(phoneNumber: string) {
    await this.clickLink('Add phone number');
    await this.expectHeading('Phone number');
    await this.main.getByRole('textbox', { name: 'Phone number', exact: true }).fill(phoneNumber);
    await this.save();
  }

  async addAddress() {
    await this.clickLink('Add address');
    await this.expectHeading('Mailing address');
    await this.main.getByRole('textbox', { name: 'Street address' }).fill('123 Main Street');
    await this.main.getByRole('combobox', { name: 'Country' }).selectOption({ label: 'Canada' });
    await this.main.getByRole('combobox', { name: 'Province, territory, state, or region' }).selectOption({ label: 'Alberta' });
    await this.main.getByRole('textbox', { name: 'City or town' }).fill('Calgary');
    await this.main.getByRole('textbox', { name: 'Postal code or ZIP' }).fill('T2P 1J9');
    await this.main.getByRole('checkbox', { name: 'Use this address as my home address' }).check();
    await this.save();
  }

  async addCommunicationPreferences() {
    await this.clickLink('Add communication preferences');
    await this.expectHeading('Communication preferences');
    await this.main.getByRole('radio', { name: 'English', exact: true }).check();
    await this.main.getByRole('radio', { name: 'By mail', exact: true }).check();

    if (this.channel === 'public') {
      await this.main.getByRole('radio', { name: /^By mail You can also view/ }).check();
    }

    await this.save();
  }

  async addContactInformation() {
    await this.addPhoneNumber('800-622-6232');
    await this.addAddress();
    await this.addCommunicationPreferences();
  }

  async addVerifiedEmailAddress(email: string) {
    await this.clickLink('Add email address');
    await this.expectHeading('Email address');
    await this.main.getByRole('textbox', { name: 'Email address' }).fill(email);
    await this.clickButton('Continue');
    await this.expectHeading('Verification code');
    await this.main.getByRole('textbox', { name: 'Verification code' }).fill('12345');
    await this.clickButton('Continue');
  }

  async addDentalInsurance() {
    await this.clickLink('Add answer - Access to private dental insurance');
    await this.expectHeading('Access to private dental insurance or coverage');
    await this.main.getByRole('radio', { name: 'No, I do not have access to private dental insurance or coverage' }).check();
    await this.main.getByRole('checkbox', { name: /^I understand that I will need to provide proof/ }).check();
    await this.save();
  }

  async addGovernmentDentalBenefits() {
    await this.clickLink('Add answer - Other government dental benefits');
    await this.answerNoGovernmentDentalBenefits();
  }

  async answerNoGovernmentDentalBenefits() {
    await this.expectHeading('Other federal, provincial or territorial dental benefits');
    await this.main.getByRole('radio', { name: 'No, I do not have federal dental benefits' }).check();
    await this.main.getByRole('radio', { name: 'No, I do not have provincial or territorial dental benefits' }).check();
    await this.save();
  }

  async addChild(child: ChildInformation) {
    await this.main.getByRole('button', { name: /^Add child \d+$/ }).click();
    await this.clickLink('Add applicant information');
    await this.expectHeading(/: information$/);

    if (child.memberId !== undefined) {
      await this.main.getByRole('textbox', { name: "Child's member ID" }).fill(child.memberId);
    }

    await this.main.getByRole('textbox', { name: 'First name' }).fill(child.firstName);
    await this.main.getByRole('textbox', { name: 'Last name' }).fill(child.lastName);
    await this.fillDateOfBirth(this.main.getByRole('group', { name: 'Date of birth' }), child.dateOfBirth);

    const sinGroup = this.main.getByRole('radiogroup', { name: 'Does this child have a Social Insurance Number (SIN)?' });

    if (child.socialInsuranceNumber === undefined) {
      await sinGroup.getByRole('radio', { name: 'No', exact: true }).check();
    } else {
      await sinGroup.getByRole('radio', { name: 'Yes', exact: true }).check();
      await this.main.getByRole('textbox', { name: "Enter the child's 9-digit SIN" }).fill(child.socialInsuranceNumber);
    }

    await this.main.getByRole('radiogroup', { name: 'Are you the parent or legal guardian of this child?' }).getByRole('radio', { name: 'Yes', exact: true }).check();
    await this.save();
    await this.expectHeading("Your child(ren)'s application");
  }

  /** The family hub's child links lack descriptive accessible names, so answers are added in card order. */
  async clickNextChildAddAnswer() {
    await this.main
      .getByRole('link', { name: /^Add answer/ })
      .first()
      .click();
  }

  async addChildParentOrGuardian() {
    await this.clickNextChildAddAnswer();
    await this.expectHeading('Parent or legal guardian');
    await this.main.getByRole('radio', { name: 'Yes', exact: true }).check();
    await this.save();
    await this.expectHeading("Your child(ren)'s application");
  }

  async addChildDentalInsurance() {
    await this.clickNextChildAddAnswer();
    await this.expectHeading(/^Access to private dental insurance or coverage for /);
    await this.main.getByRole('radio', { name: /^No, .+ does not have access to private dental insurance or coverage$/ }).check();
    await this.main.getByRole('checkbox', { name: /^I understand/ }).check();
    await this.save();
    await this.expectHeading("Your child(ren)'s application");
  }

  async addChildGovernmentDentalBenefits() {
    await this.clickNextChildAddAnswer();
    await this.expectHeading(/access to other federal, provincial or territorial dental benefits$/);
    await this.main.getByRole('radio', { name: /^No, .+ federal dental benefits$/ }).check();
    await this.main.getByRole('radio', { name: /^No, .+ provincial or territorial dental benefits$/ }).check();
    await this.save();
    await this.expectHeading("Your child(ren)'s application");
  }

  async addChildApplication(child: ChildInformation) {
    await this.addChild(child);
    await this.addChildDentalInsurance();
    await this.addChildGovernmentDentalBenefits();
  }

  async submitApplication() {
    await this.next('Submit');
    await this.expectHeading('Submit your application');
    await this.main.getByRole('checkbox', { name: /^I confirm that all the information provided in the application is correct/ }).check();
    await this.main.getByRole('checkbox', { name: /^I understand the CDCP eligibility criteria/ }).check();
    await this.clickButton('Submit');
    await this.expectHeading('Application successfully submitted');
  }
}
