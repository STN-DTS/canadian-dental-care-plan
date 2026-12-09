import { expect, test } from '@playwright/test';

import { ApplicationJourney } from '../../pages/application/application-journey';
import type { PersonalInformation, TypeOfApplication } from '../../pages/application/application-journey';

const applicant = {
  memberId: '10000000002',
  firstName: 'John',
  lastName: 'Doe',
  dateOfBirth: { year: '1983', month: '07', day: '17' },
  socialInsuranceNumber: '800000408',
} as const satisfies PersonalInformation;

const child = {
  memberId: '10000000003',
  firstName: 'John Jr.',
  lastName: 'Doe',
  dateOfBirth: { year: '2020', month: '01', day: '01' },
  socialInsuranceNumber: '800000424',
};

const renewalLetterText = 'We have received your application. You will be sent a letter within 30 calendar days to let you know if you are eligible for the plan.';

async function startRenewal(journey: ApplicationJourney, typeOfApplication: TypeOfApplication) {
  await journey.start();
  await journey.acceptTermsAndConditions();
  await journey.confirmTaxFiling();
  await journey.goToYourApplication();
  await journey.selectTypeOfApplication(typeOfApplication);
  await journey.enterPersonalInformation(applicant);
  await journey.startApplication();
}

async function completeAdultSections(journey: ApplicationJourney) {
  await journey.expectHeading('Your marital status');
  await journey.addMaritalStatus('Married', { socialInsuranceNumber: '800000655', yearOfBirth: '1970' });
  await journey.expectHeading('Your marital status');
  await journey.next();

  await journey.expectHeading('Your contact information');
  await journey.addContactInformation();
  await journey.expectHeading('Your contact information');
  await journey.next();

  await journey.expectHeading('Your access to dental insurance');
  await journey.addDentalInsurance();
  await journey.addGovernmentDentalBenefits();
  await journey.expectHeading('Your access to dental insurance');
}

test.describe('Public renewal application', () => {
  test.setTimeout(120_000);

  test('member is not found when the SIN does not match the member ID', async ({ page }) => {
    const journey = new ApplicationJourney(page, 'public');
    await journey.start();
    await journey.acceptTermsAndConditions();
    await journey.confirmTaxFiling();
    await journey.goToYourApplication();
    await journey.selectTypeOfApplication('adult');

    await journey.clickLink('Add personal information');
    await journey.expectHeading('Personal information');
    await journey.main.getByRole('textbox', { name: 'Member ID' }).fill(applicant.memberId);
    await journey.main.getByRole('textbox', { name: 'First name' }).fill(applicant.firstName);
    await journey.main.getByRole('textbox', { name: 'Last name' }).fill(applicant.lastName);
    await journey.fillDateOfBirth(journey.main.getByRole('group', { name: 'Date of birth' }), applicant.dateOfBirth);
    await journey.main.getByRole('textbox', { name: 'Social Insurance Number (SIN)' }).fill('800000002');
    await journey.save();

    await expect(journey.main.getByRole('alert').filter({ hasText: "We couldn't find your Canadian Dental Care Plan (CDCP) account" })).toBeVisible();
  });

  test('adult member can submit a renewal', async ({ page }) => {
    const journey = new ApplicationJourney(page, 'public');
    await startRenewal(journey, 'adult');
    await expect(page).toHaveURL(/\/en\/application\/[^/]+\/renewal\/adult\/marital-status$/);

    await completeAdultSections(journey);
    await journey.submitApplication();

    await expect(page).toHaveURL(/\/renewal\/adult\/confirmation$/);
    await expect(journey.main.getByText(renewalLetterText)).toBeVisible();
  });

  test('parent can submit a renewal for a child', async ({ page }) => {
    const journey = new ApplicationJourney(page, 'public');
    await startRenewal(journey, 'children');
    await expect(page).toHaveURL(/\/en\/application\/[^/]+\/renewal\/children\/parent-or-guardian$/);

    await journey.expectHeading('Parent or legal guardian information');
    await journey.addMaritalStatus('Single');
    await journey.expectHeading('Parent or legal guardian information');
    await journey.addContactInformation();
    await journey.expectHeading('Parent or legal guardian information');
    await journey.next();

    await journey.expectHeading("Your child(ren)'s application");
    await journey.addChildApplication(child);
    await journey.submitApplication();

    await expect(page).toHaveURL(/\/renewal\/children\/confirmation$/);
    await expect(journey.main.getByText(renewalLetterText)).toBeVisible();
  });

  test('family can submit a renewal for an adult and a child', async ({ page }) => {
    const journey = new ApplicationJourney(page, 'public');
    await startRenewal(journey, 'family');
    await expect(page).toHaveURL(/\/en\/application\/[^/]+\/renewal\/family\/marital-status$/);

    await completeAdultSections(journey);
    await journey.next();

    await journey.expectHeading("Your child(ren)'s application");
    await journey.addChildApplication(child);
    await journey.submitApplication();

    await expect(page).toHaveURL(/\/renewal\/family\/confirmation$/);
    await expect(journey.main.getByText(renewalLetterText)).toBeVisible();
  });
});
