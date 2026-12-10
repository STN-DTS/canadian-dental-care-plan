import { defineConfig, devices } from '@playwright/test';
import type { ReporterDescription } from '@playwright/test';

const isCI = Boolean(process.env.CI);
const defaultPort = process.env.PORT ?? '3000';
const errorCorrelationPort = '3100';
const sessionStoragePort = '3101';
const intakeApplicationPort = '3102';
const renewalApplicationPort = '3103';

// hCaptcha has no offline mock and its widget never resolves without the external script, so application
// journeys that submit run without it.
const applicationFeatures = 'view-letters,status,show-prototype-banner,doc-upload';

// Playwright's localhost readiness check can hang on IPv4 in WSL, so probe IPv6 loopback instead.
const webServerHost = process.env.WSL_DISTRO_NAME ? '[::1]' : 'localhost';

/**
 * Shared non-secret E2E server environment for a given localhost port.
 */
function createServerEnv(port: string, overrides: Record<string, string> = {}): Record<string, string> {
  // oxfmt-ignore
  return {
    AUTH_JWT_PRIVATE_KEY: 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQCwaAVE/rAjZjCYKBljlVCgQ8uGB3f3twi4UDKpD51IeGwJeVkUG+b2XtUIzgiRro3yjkhfewace5Jn0utODqMIPgSNaQQuH0tIXEgijX1d5ILHrfx8ZkAeLkp2E14pHwZyJrB1tT83Kr/CfvjTuhVbmD2rycL8YGXLInxAXWJnPdT3a6gQtL0X1DuE2zBzJlEKsacRnaiexRmNXxCV+W8hcBgbJHcovjhNqeMMqI5Md2aYk1ZbkiOdNYW9JdcnUIc/4zIZjOBQZW2/XMH4TY+0DFLSbNc6OeJluXB9LnDP92TIR416ZZs47TJEC5VtD8uoPN89HCTNo5dTaWyPeKTTAgMBAAECggEAA0OlWJNhUgu0AMppT+77R1yCFputJF2vUZXxuqIF0NyPONrXuelF9/jle0+ZI7w7ju5Pc0UmON9tGF/Xs6QHGmySLTdnoRnSCCxXWO04zyMxrhrR1Juc80523jGVCRkYDqnNR4R3VLv2/t6KieMawuKBJq0JuUOE3YETYC90QxoIym197Xf13bfPKmIse0AOOrJMOGCxm6CBVALpkgXlzo0ehfP/0mPHqKJ0vC1ETEc+qLinkCBwfihE+mhKu/f/j4E+w48BZKB9Ni2veRmz6wLdH7BSr/4vGF47z1aFpDQNT/aqomtrqvHXFh1yNO8Fu+9GzNgI48DRCi2+xoD4AQKBgQDVkXgLH12KYjIUXn+dpMwegzJGcaNwK8noYBxnArzMHtsSIn3tTaCYOeb/5WiGxdtE1hybc0uhRDQDVwRQrqVCjggikbBnIgarZ0CnAX/JWFtqm4iZrwqXccn4nSGkmxZWoYNoGrF9shQtF37QYxcWs9JEPy7oyxLFEjz6G5JsAQKBgQDTdGstG6GBJlGxuQPk+YGgVlVQ6G8ECWx3uST+XUjSk6FYWtV/LgVStkRufkruBDFaSVYjMHR53yCLJUpGyCc8Uw0IxyNJnu8bQW07oL94kfFJgA5ndlAonWrQWnbIBOQ87RAD5oN5TwyxlqS8V8OGgamdne9m0mFGJhDDhkmg0wKBgHQuQqOqWHSjnqK+FaZotDIVJRB1WXf4Gkqznj/bmWFhl8NxyBeEF004kpW68vX+RJ5Z7A4U1pvQQotelxZdK8HdCkfkAZbZR8+Ox/kSM7YQvwpruhAAzT49xKXetSKay7gs/RNxEgVTDu7IzVAH19Od11ERHi+96WQT2+Ajh7ABAoGBAMV7FpU8Futc9DL8zYxNESjDOE6lpPiqLGjruobsbBRt1+OCgZ2TR1ll7CcdP7FmrQjbMN0QZddj8SrCmsncJ/iIv8WQ5X3eNwTHZ9KmX+uksSmptMofjuE/kwAfXIuVNetIowphgCwNDZfVTuivNmYqNlSDqY/nrv0qk8FnauANAoGAZ7v8TB8GDzYp29MS++ymaOGpgTbX74BRuxGY2wk4xX13Ugxo2sq37afNehxxN0BLjtkie5KDzqEjkCmEb6zTUtJO3bLLnvFgNl+ZD7v8VI0Ehkom3YFCxCdhX8Z6M7ow3OLPilLx6LPyHwWI9yhLQ0q59UlSH0zhUmZqguHudE4=',
    AUTH_JWT_PUBLIC_KEY: 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAsGgFRP6wI2YwmCgZY5VQoEPLhgd397cIuFAyqQ+dSHhsCXlZFBvm9l7VCM4Ika6N8o5IX3sGnHuSZ9LrTg6jCD4EjWkELh9LSFxIIo19XeSCx638fGZAHi5KdhNeKR8GciawdbU/Nyq/wn7407oVW5g9q8nC/GBlyyJ8QF1iZz3U92uoELS9F9Q7hNswcyZRCrGnEZ2onsUZjV8QlflvIXAYGyR3KL44TanjDKiOTHdmmJNWW5IjnTWFvSXXJ1CHP+MyGYzgUGVtv1zB+E2PtAxS0mzXOjniZblwfS5wz/dkyEeNemWbOO0yRAuVbQ/LqDzfPRwkzaOXU2lsj3ik0wIDAQAB',
    AUTH_LOGOUT_REDIRECT_URL: `http://localhost:${port}/`,
    AUTH_RAOIDC_BASE_URL: `http://localhost:${port}/oidc`,
    AUTH_RAOIDC_CLIENT_ID: 'CDCP',
    AUTH_RASCL_LOGOUT_URL: `http://localhost:${port}/`,
    ENABLED_FEATURES: 'hcaptcha,view-letters,status,show-prototype-banner,doc-upload',
    ENABLED_MOCKS: 'cct,code-tables,evidentiary-document,gc-notify,power-platform,profile,raoidc,status-check,verification-code,wsaddress',
    GC_NOTIFY_API_KEY: '00000000000000000000000000000000',
    HCAPTCHA_SECRET_KEY: '0x0000000000000000000000000000000000000000',
    HCAPTCHA_SITE_KEY: '10000000-ffff-ffff-ffff-000000000001',
    INTEROP_API_BASE_URI: 'https://api.example.com',
    INTEROP_API_SUBSCRIPTION_KEY: '00000000000000000000000000000000',
    INTEROP_DOCUMENT_UPLOAD_PROVIDER: 'mock',
    MOCK_AUTH_ALLOWED_REDIRECTS: `http://localhost:${port}/auth/callback/raoidc`,
    PORT: port,
    RATE_LIMIT_ENABLED: 'false',
    SESSION_COOKIE_SECURE: 'false',
    SESSION_STORAGE_TYPE: process.env.SESSION_STORAGE_TYPE ?? 'memory',
    ...overrides,
  };
}

/**
 * Determines the appropriate Playwright reporter configuration based on the environment.
 *
 * @returns An array of Playwright reporter configurations based on the environment.
 */
function getReporterConfig(): ReporterDescription[] {
  if (!isCI) {
    return [['list'], ['html']];
  }

  return [['dot'], ['html', { open: 'never' }]];
}

export default defineConfig({
  testDir: './e2e',
  timeout: 15 * 1000,
  expect: { timeout: 10 * 1000 },
  fullyParallel: true,
  forbidOnly: isCI,
  retries: isCI ? 2 : 0,
  workers: isCI ? 1 : undefined,
  reporter: getReporterConfig(),
  use: {
    screenshot: process.env.E2E_SCREENSHOTS === 'true' ? { mode: 'on', fullPage: true } : 'off',
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      testIgnore: ['**/error-correlation.spec.ts', '**/session-storage.spec.ts', '**/application/**'],
      use: { ...devices['Desktop Chrome'], baseURL: `http://localhost:${defaultPort}/` },
    },
    {
      name: 'error-correlation',
      testMatch: '**/error-correlation.spec.ts',
      outputDir: './test-results/error-correlation',
      use: { ...devices['Desktop Chrome'], baseURL: `http://localhost:${errorCorrelationPort}/` },
    },
    {
      name: 'session-storage',
      testMatch: '**/session-storage.spec.ts',
      outputDir: './test-results/session-storage',
      use: { ...devices['Desktop Chrome'], baseURL: `http://localhost:${sessionStoragePort}/` },
    },
    {
      name: 'application-intake',
      testMatch: '**/application/intake/**/*.spec.ts',
      outputDir: './test-results/application-intake',
      use: { ...devices['Desktop Chrome'], baseURL: `http://localhost:${intakeApplicationPort}/`, actionTimeout: 10 * 1000 },
    },
    {
      name: 'application-renewal',
      testMatch: '**/application/renewal/**/*.spec.ts',
      outputDir: './test-results/application-renewal',
      use: { ...devices['Desktop Chrome'], baseURL: `http://localhost:${renewalApplicationPort}/`, actionTimeout: 10 * 1000 },
    },
  ],
  webServer: [
    {
      name: 'chromium',
      command: 'pnpm run start',
      url: `http://${webServerHost}:${defaultPort}/`,
      reuseExistingServer: !isCI,
      stdout: 'ignore',
      stderr: 'pipe',
      env: createServerEnv(defaultPort),
    },
    {
      name: 'error-correlation',
      command: 'mkdir -p test-results && pnpm run start > test-results/error-correlation-server.log 2>&1',
      url: `http://${webServerHost}:${errorCorrelationPort}/`,
      reuseExistingServer: false,
      stdout: 'ignore',
      stderr: 'pipe',
      env: createServerEnv(errorCorrelationPort, {
        // hCaptcha has no mock; the status checker skips it when the feature is off.
        ENABLED_FEATURES: 'status',
        AUDIT_LOG_ENABLED: 'false',
        OTEL_SDK_DISABLED: 'true',
      }),
    },
    {
      name: 'session-storage',
      command: 'pnpm run start',
      url: `http://${webServerHost}:${sessionStoragePort}/`,
      reuseExistingServer: false,
      stdout: 'ignore',
      stderr: 'pipe',
      env: createServerEnv(sessionStoragePort, {
        ENABLED_FEATURES: 'view-letters,status,show-prototype-banner,doc-upload',
        SESSION_EXPIRES_SECONDS: '15',
        SESSION_STORAGE_TTL_OFFSET_SECONDS: '0',
        AUDIT_LOG_ENABLED: 'false',
        OTEL_SDK_DISABLED: 'true',
      }),
    },
    {
      name: 'application-intake',
      command: 'pnpm run start',
      url: `http://${webServerHost}:${intakeApplicationPort}/`,
      reuseExistingServer: false,
      stdout: 'ignore',
      stderr: 'pipe',
      env: createServerEnv(intakeApplicationPort, {
        ENABLED_FEATURES: applicationFeatures,
        // A past renewal period makes every new application an intake.
        RENEWAL_PERIOD_START_DATE: '2000-01-01T00:00:00.000Z',
        RENEWAL_PERIOD_END_DATE: '2000-01-01T23:59:59.999Z',
        AUDIT_LOG_ENABLED: 'false',
        OTEL_SDK_DISABLED: 'true',
      }),
    },
    {
      name: 'application-renewal',
      command: 'pnpm run start',
      url: `http://${webServerHost}:${renewalApplicationPort}/`,
      reuseExistingServer: false,
      stdout: 'ignore',
      stderr: 'pipe',
      env: createServerEnv(renewalApplicationPort, {
        ENABLED_FEATURES: applicationFeatures,
        // An open-ended renewal period makes every new application a renewal.
        RENEWAL_PERIOD_START_DATE: '2000-01-01T00:00:00.000Z',
        RENEWAL_PERIOD_END_DATE: '2099-12-31T23:59:59.999Z',
        AUDIT_LOG_ENABLED: 'false',
        OTEL_SDK_DISABLED: 'true',
      }),
    },
  ],
});
