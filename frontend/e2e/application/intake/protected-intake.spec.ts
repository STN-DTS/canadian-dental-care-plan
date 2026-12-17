import { expect, test } from '../../fixtures/application';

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

test.describe('Protected intake application', () => {
  test.setTimeout(120_000);

  test('adult applicant must verify their email and can submit an application', async ({ page, protectedApplicationIntake }) => {
    await protectedApplicationIntake.startFlow('adult', applicant);
    await expect(page).toHaveURL(/\/en\/protected\/application\/[^/]+\/intake\/adult\/marital-status$/);

    await protectedApplicationIntake.completeMaritalStatusSection();

    await protectedApplicationIntake.expectHeading('Your contact information');
    await protectedApplicationIntake.next();
    await protectedApplicationIntake.expectHeading('Your contact information');
    await expect(page.getByText('You must complete the "Email address" section before continuing.').first()).toBeVisible();
    await protectedApplicationIntake.addContactInformation();
    await protectedApplicationIntake.expectHeading('Your contact information');
    await protectedApplicationIntake.next();
    await protectedApplicationIntake.expectHeading('Your contact information');
    await expect(page.getByText('You must complete the "Email address" section before continuing.').first()).toBeVisible();
    await protectedApplicationIntake.addVerifiedEmailAddress(email);
    await protectedApplicationIntake.expectHeading('Your contact information');
    await protectedApplicationIntake.next();

    await protectedApplicationIntake.completeDentalInsuranceSection();
    await protectedApplicationIntake.submitApplication();

    await expect(page).toHaveURL(/\/intake\/adult\/confirmation$/);
    await expect(protectedApplicationIntake.applicationCodeText).toBeVisible();
  });

  test('parent can submit an application for a child', async ({ page, protectedApplicationIntake }) => {
    await protectedApplicationIntake.startFlow('children', applicant);
    await expect(page).toHaveURL(/\/en\/protected\/application\/[^/]+\/intake\/children\/parent-or-guardian$/);

    await protectedApplicationIntake.completeParentOrGuardianSections(email);

    await protectedApplicationIntake.expectHeading("Your child(ren)'s application");
    await protectedApplicationIntake.addChildApplication(child);
    await protectedApplicationIntake.submitApplication();

    await expect(page).toHaveURL(/\/intake\/children\/confirmation$/);
    await expect(protectedApplicationIntake.applicationCodeText).toBeVisible();
  });

  test('family can submit an application for an adult and a child', async ({ page, protectedApplicationIntake }) => {
    await protectedApplicationIntake.startFlow('family', applicant);
    await expect(page).toHaveURL(/\/en\/protected\/application\/[^/]+\/intake\/family\/marital-status$/);

    await protectedApplicationIntake.completeAdultSections(email);
    await protectedApplicationIntake.next();

    await protectedApplicationIntake.expectHeading("Your child(ren)'s application");
    await protectedApplicationIntake.addChildApplication(child);
    await protectedApplicationIntake.submitApplication();

    await expect(page).toHaveURL(/\/intake\/family\/confirmation$/);
    await expect(protectedApplicationIntake.applicationCodeText).toBeVisible();
  });
});
