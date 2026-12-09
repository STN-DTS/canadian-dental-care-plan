import { expect, test } from '../../fixtures/application';

const applicant = {
  firstName: 'Jane',
  lastName: 'Doe',
  dateOfBirth: { year: '1980', month: '01', day: '15' },
  socialInsuranceNumber: '800000408',
};

const child = {
  firstName: 'Jimmy',
  lastName: 'Doe',
  dateOfBirth: { year: '2020', month: '01', day: '01' },
};

test.describe('Public intake application', () => {
  test.setTimeout(120_000);

  test('adult applicant can submit an application', async ({ page, publicApplicationIntake }) => {
    await publicApplicationIntake.startFlow('adult', applicant);
    await expect(page).toHaveURL(/\/en\/application\/[^/]+\/intake\/adult\/marital-status$/);

    await publicApplicationIntake.completeAdultSections();
    await publicApplicationIntake.submitApplication();

    await expect(page).toHaveURL(/\/intake\/adult\/confirmation$/);
    await expect(publicApplicationIntake.applicationCodeText).toBeVisible();
  });

  test('parent can submit an application for a child', async ({ page, publicApplicationIntake }) => {
    await publicApplicationIntake.startFlow('children', applicant);
    await expect(page).toHaveURL(/\/en\/application\/[^/]+\/intake\/children\/parent-or-guardian$/);

    await publicApplicationIntake.completeParentOrGuardianSections();

    await publicApplicationIntake.expectHeading("Your child(ren)'s application");
    await publicApplicationIntake.addChildApplication(child);
    await publicApplicationIntake.submitApplication();

    await expect(page).toHaveURL(/\/intake\/children\/confirmation$/);
    await expect(publicApplicationIntake.applicationCodeText).toBeVisible();
  });

  test('family can submit an application for an adult and a child', async ({ page, publicApplicationIntake }) => {
    await publicApplicationIntake.startFlow('family', applicant);
    await expect(page).toHaveURL(/\/en\/application\/[^/]+\/intake\/family\/marital-status$/);

    await publicApplicationIntake.completeAdultSections();
    await publicApplicationIntake.next();

    await publicApplicationIntake.expectHeading("Your child(ren)'s application");
    await publicApplicationIntake.addChildApplication(child);
    await publicApplicationIntake.submitApplication();

    await expect(page).toHaveURL(/\/intake\/family\/confirmation$/);
    await expect(publicApplicationIntake.applicationCodeText).toBeVisible();
  });
});
