import { test as base } from '@playwright/test';

import { ProtectedApplicationIntake } from '../pages/application/protected-application-intake';
import { ProtectedApplicationRenewal } from '../pages/application/protected-application-renewal';
import { PublicApplicationIntake } from '../pages/application/public-application-intake';
import { PublicApplicationRenewal } from '../pages/application/public-application-renewal';

export const test = base.extend<{
  protectedApplicationIntake: ProtectedApplicationIntake;
  protectedApplicationRenewal: ProtectedApplicationRenewal;
  publicApplicationIntake: PublicApplicationIntake;
  publicApplicationRenewal: PublicApplicationRenewal;
}>({
  protectedApplicationIntake: async ({ page }, use) => {
    await use(new ProtectedApplicationIntake(page));
  },
  protectedApplicationRenewal: async ({ page }, use) => {
    await use(new ProtectedApplicationRenewal(page));
  },
  publicApplicationIntake: async ({ page }, use) => {
    await use(new PublicApplicationIntake(page));
  },
  publicApplicationRenewal: async ({ page }, use) => {
    await use(new PublicApplicationRenewal(page));
  },
});

export { expect } from '@playwright/test';
