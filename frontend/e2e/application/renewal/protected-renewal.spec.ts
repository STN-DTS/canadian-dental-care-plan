import { expect, test } from '../../fixtures/application';

const email = 'john.doe@example.com';

test.describe('Protected renewal application', () => {
  test.setTimeout(120_000);

  test('adult member can renew with on-file information and a required marital status', async ({ page, protectedApplicationRenewal }) => {
    await protectedApplicationRenewal.startFlow(['John Doe']);
    await expect(page).toHaveURL(/\/en\/protected\/application\/[^/]+\/renewal\/adult\/marital-status$/);

    await protectedApplicationRenewal.completeAdultSections(email);
    await protectedApplicationRenewal.submitApplication();

    await expect(page).toHaveURL(/\/renewal\/adult\/confirmation$/);
    await expect(protectedApplicationRenewal.renewalLetterText).toBeVisible();
  });

  test('parent can renew for a child', async ({ page, protectedApplicationRenewal }) => {
    await protectedApplicationRenewal.startFlow(['John Jr. Doe']);
    await expect(page).toHaveURL(/\/en\/protected\/application\/[^/]+\/renewal\/children\/parent-or-guardian$/);

    await protectedApplicationRenewal.expectHeading('Parent or legal guardian information');
    await protectedApplicationRenewal.addMaritalStatus('Single');
    await protectedApplicationRenewal.confirmContactInformation('Parent or legal guardian information', email);
    await protectedApplicationRenewal.next();

    await protectedApplicationRenewal.completeChildSections();
    await protectedApplicationRenewal.submitApplication();

    await expect(page).toHaveURL(/\/renewal\/children\/confirmation$/);
    await expect(protectedApplicationRenewal.renewalLetterText).toBeVisible();
  });

  test('family can renew for an adult and a child, updating on-file information', async ({ page, protectedApplicationRenewal }) => {
    await protectedApplicationRenewal.startFlow(['John Doe', 'John Jr. Doe']);
    await expect(page).toHaveURL(/\/en\/protected\/application\/[^/]+\/renewal\/family\/marital-status$/);

    await protectedApplicationRenewal.completeAdultSections(email, 'update');
    await protectedApplicationRenewal.next();

    await protectedApplicationRenewal.completeChildSections();
    await protectedApplicationRenewal.submitApplication();

    await expect(page).toHaveURL(/\/renewal\/family\/confirmation$/);
    await expect(protectedApplicationRenewal.renewalLetterText).toBeVisible();
  });
});
