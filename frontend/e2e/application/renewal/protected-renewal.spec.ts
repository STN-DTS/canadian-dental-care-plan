import { expect, test } from '@playwright/test';

import { ApplicationJourney } from '../../pages/application/application-journey';

const email = 'john.doe@example.com';
const renewalLetterText = 'We have received your application. You will be sent a letter within 30 calendar days to let you know if you are eligible for the plan.';

async function startRenewal(journey: ApplicationJourney, memberNames: readonly string[]) {
  await journey.start();
  await journey.acceptTermsAndConditions();
  await journey.confirmTaxFiling();
  await journey.selectRenewalMembers(memberNames);
  await journey.startApplication();
}

type OnFileAction = 'unchanged' | 'update';

async function confirmContactInformation(journey: ApplicationJourney, hubHeading: string, phoneNumber: OnFileAction = 'unchanged') {
  await journey.expectHeading(hubHeading);

  if (phoneNumber === 'update') {
    await journey.clickLink('Update my phone number');
    await journey.expectHeading('Phone number');
    await journey.main.getByRole('textbox', { name: 'Phone number', exact: true }).fill('800-622-6232');
    await journey.save();
    await journey.expectHeading(hubHeading);
    await expect(journey.main.getByRole('button', { name: 'My phone number has not changed' })).toBeHidden();
  } else {
    await journey.confirmUnchanged('My phone number has not changed');
  }

  await journey.confirmUnchanged('My mailing and home address has not changed');
  await journey.addCommunicationPreferences();
  await journey.expectHeading(hubHeading);
  await journey.addVerifiedEmailAddress(email);
  await journey.expectHeading(hubHeading);
}

async function completeAdultSections(journey: ApplicationJourney, onFileAction: OnFileAction = 'unchanged') {
  await journey.expectHeading('Your marital status');
  await expect(journey.nextLink).toBeDisabled();
  await journey.addMaritalStatus('Single');
  await journey.expectHeading('Your marital status');
  await journey.next();

  await confirmContactInformation(journey, 'Your contact information', onFileAction);
  await journey.next();

  await journey.expectHeading('Your access to dental insurance');
  await journey.addDentalInsurance();
  await journey.expectHeading('Your access to dental insurance');

  if (onFileAction === 'update') {
    await journey.clickLink('Update my access to government dental benefits');
    await journey.answerNoGovernmentDentalBenefits();
  } else {
    await journey.confirmUnchanged('My access to government dental benefits has not changed');
  }

  await journey.expectHeading('Your access to dental insurance');
}

async function completeChildSections(journey: ApplicationJourney) {
  await journey.expectHeading("Your child(ren)'s application");
  await journey.addChildParentOrGuardian();
  await journey.addChildDentalInsurance();
  await journey.confirmUnchanged("My child's access to government dental benefits has not changed");
  await journey.expectHeading("Your child(ren)'s application");
}

test.describe('Protected renewal application', () => {
  test.setTimeout(120_000);

  test('adult member can renew with on-file information and a required marital status', async ({ page }) => {
    const journey = new ApplicationJourney(page, 'protected');
    await startRenewal(journey, ['John Doe']);
    await expect(page).toHaveURL(/\/en\/protected\/application\/[^/]+\/renewal\/adult\/marital-status$/);

    await completeAdultSections(journey);
    await journey.submitApplication();

    await expect(page).toHaveURL(/\/renewal\/adult\/confirmation$/);
    await expect(journey.main.getByText(renewalLetterText)).toBeVisible();
  });

  test('parent can renew for a child', async ({ page }) => {
    const journey = new ApplicationJourney(page, 'protected');
    await startRenewal(journey, ['John Jr. Doe']);
    await expect(page).toHaveURL(/\/en\/protected\/application\/[^/]+\/renewal\/children\/parent-or-guardian$/);

    await journey.expectHeading('Parent or legal guardian information');
    await journey.addMaritalStatus('Single');
    await confirmContactInformation(journey, 'Parent or legal guardian information');
    await journey.next();

    await completeChildSections(journey);
    await journey.submitApplication();

    await expect(page).toHaveURL(/\/renewal\/children\/confirmation$/);
    await expect(journey.main.getByText(renewalLetterText)).toBeVisible();
  });

  test('family can renew for an adult and a child, updating on-file information', async ({ page }) => {
    const journey = new ApplicationJourney(page, 'protected');
    await startRenewal(journey, ['John Doe', 'John Jr. Doe']);
    await expect(page).toHaveURL(/\/en\/protected\/application\/[^/]+\/renewal\/family\/marital-status$/);

    await completeAdultSections(journey, 'update');
    await journey.next();

    await completeChildSections(journey);
    await journey.submitApplication();

    await expect(page).toHaveURL(/\/renewal\/family\/confirmation$/);
    await expect(journey.main.getByText(renewalLetterText)).toBeVisible();
  });
});
