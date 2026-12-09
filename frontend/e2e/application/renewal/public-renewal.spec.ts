import { expect, test } from '../../fixtures/application';
import type { PersonalInformation } from '../../pages/application/application-page';

const applicant = {
  memberId: '10000000002',
  firstName: 'John',
  lastName: 'Doe',
  dateOfBirth: { year: '1983', month: '07', day: '17' },
  socialInsuranceNumber: '800000408',
} as const satisfies PersonalInformation;

const partner = {
  socialInsuranceNumber: '800000655',
  yearOfBirth: '1970',
};

const child = {
  memberId: '10000000003',
  firstName: 'John Jr.',
  lastName: 'Doe',
  dateOfBirth: { year: '2020', month: '01', day: '01' },
  socialInsuranceNumber: '800000424',
};

test.describe('Public renewal application', () => {
  test.setTimeout(120_000);

  test('member is not found when the SIN does not match the member ID', async ({ publicApplicationRenewal }) => {
    await publicApplicationRenewal.startEntry('adult');
    await publicApplicationRenewal.fillPersonalInformationForm({ ...applicant, socialInsuranceNumber: '800000002' });

    await expect(publicApplicationRenewal.accountNotFoundAlert).toBeVisible();
  });

  test('adult member can submit a renewal', async ({ page, publicApplicationRenewal }) => {
    await publicApplicationRenewal.startFlow('adult', applicant);
    await expect(page).toHaveURL(/\/en\/application\/[^/]+\/renewal\/adult\/marital-status$/);

    await publicApplicationRenewal.completeAdultSections('Married', partner);
    await publicApplicationRenewal.submitApplication();

    await expect(page).toHaveURL(/\/renewal\/adult\/confirmation$/);
    await expect(publicApplicationRenewal.renewalLetterText).toBeVisible();
  });

  test('parent can submit a renewal for a child', async ({ page, publicApplicationRenewal }) => {
    await publicApplicationRenewal.startFlow('children', applicant);
    await expect(page).toHaveURL(/\/en\/application\/[^/]+\/renewal\/children\/parent-or-guardian$/);

    await publicApplicationRenewal.completeParentOrGuardianSections();

    await publicApplicationRenewal.expectHeading("Your child(ren)'s application");
    await publicApplicationRenewal.addChildApplication(child);
    await publicApplicationRenewal.submitApplication();

    await expect(page).toHaveURL(/\/renewal\/children\/confirmation$/);
    await expect(publicApplicationRenewal.renewalLetterText).toBeVisible();
  });

  test('family can submit a renewal for an adult and a child', async ({ page, publicApplicationRenewal }) => {
    await publicApplicationRenewal.startFlow('family', applicant);
    await expect(page).toHaveURL(/\/en\/application\/[^/]+\/renewal\/family\/marital-status$/);

    await publicApplicationRenewal.completeAdultSections('Married', partner);
    await publicApplicationRenewal.next();

    await publicApplicationRenewal.expectHeading("Your child(ren)'s application");
    await publicApplicationRenewal.addChildApplication(child);
    await publicApplicationRenewal.submitApplication();

    await expect(page).toHaveURL(/\/renewal\/family\/confirmation$/);
    await expect(publicApplicationRenewal.renewalLetterText).toBeVisible();
  });
});
