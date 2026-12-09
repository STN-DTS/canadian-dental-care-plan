import { expect, test } from '@playwright/test';

import { ApplicationJourney } from '../../pages/application/application-journey';
import type { TypeOfApplication } from '../../pages/application/application-journey';

const applicant = {
  firstName: 'John',
  lastName: 'Doe',
  dateOfBirth: { year: '1983', month: '07', day: '17' },
  socialInsuranceNumber: '800000408',
};

const child = {
  firstName: 'Jimmy',
  lastName: 'Doe',
  dateOfBirth: { year: '2020', month: '01', day: '01' },
};

const email = 'john.doe@example.com';

async function startIntake(journey: ApplicationJourney, typeOfApplication: TypeOfApplication) {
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
  await journey.addMaritalStatus('Single');
  await journey.expectHeading('Your marital status');
  await journey.next();

  await journey.expectHeading('Your contact information');
  await expect(journey.nextLink).toBeDisabled();
  await journey.addContactInformation();
  await journey.expectHeading('Your contact information');
  await expect(journey.nextLink).toBeDisabled();
  await journey.addVerifiedEmailAddress(email);
  await journey.expectHeading('Your contact information');
  await journey.next();

  await journey.expectHeading('Your access to dental insurance');
  await journey.addDentalInsurance();
  await journey.addGovernmentDentalBenefits();
  await journey.expectHeading('Your access to dental insurance');
}

test.describe('Protected intake application', () => {
  test.setTimeout(120_000);

  test('adult applicant must verify their email and can submit an application', async ({ page }) => {
    const journey = new ApplicationJourney(page, 'protected');
    await startIntake(journey, 'adult');
    await expect(page).toHaveURL(/\/en\/protected\/application\/[^/]+\/intake\/adult\/marital-status$/);

    await completeAdultSections(journey);
    await journey.submitApplication();

    await expect(page).toHaveURL(/\/intake\/adult\/confirmation$/);
    await expect(journey.main.getByText('Your application code is:')).toBeVisible();
  });

  test('parent can submit an application for a child', async ({ page }) => {
    const journey = new ApplicationJourney(page, 'protected');
    await startIntake(journey, 'children');
    await expect(page).toHaveURL(/\/en\/protected\/application\/[^/]+\/intake\/children\/parent-or-guardian$/);

    await journey.expectHeading('Parent or legal guardian information');
    await journey.addMaritalStatus('Single');
    await journey.expectHeading('Parent or legal guardian information');
    await journey.addContactInformation();
    await journey.expectHeading('Parent or legal guardian information');
    await journey.addVerifiedEmailAddress(email);
    await journey.expectHeading('Parent or legal guardian information');
    await journey.next();

    await journey.expectHeading("Your child(ren)'s application");
    await journey.addChildApplication(child);
    await journey.submitApplication();

    await expect(page).toHaveURL(/\/intake\/children\/confirmation$/);
    await expect(journey.main.getByText('Your application code is:')).toBeVisible();
  });

  test('family can submit an application for an adult and a child', async ({ page }) => {
    const journey = new ApplicationJourney(page, 'protected');
    await startIntake(journey, 'family');
    await expect(page).toHaveURL(/\/en\/protected\/application\/[^/]+\/intake\/family\/marital-status$/);

    await completeAdultSections(journey);
    await journey.next();

    await journey.expectHeading("Your child(ren)'s application");
    await journey.addChildApplication(child);
    await journey.submitApplication();

    await expect(page).toHaveURL(/\/intake\/family\/confirmation$/);
    await expect(journey.main.getByText('Your application code is:')).toBeVisible();
  });
});
