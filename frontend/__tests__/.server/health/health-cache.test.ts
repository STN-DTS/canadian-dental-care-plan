import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { CacheFactory } from '~/.server/caching/cache-factory';
import type { RedisService } from '~/.server/data/redis/redis-service';
import type {
  AddressValidationRepository,
  ApplicantRepository,
  ApplicationStatusRepository,
  ClientFriendlyStatusRepository,
  CountryRepository,
  GovernmentInsurancePlanRepository,
  LetterRepository,
  LetterTypeRepository,
  ProvinceTerritoryStateRepository,
  VerificationCodeRepository,
} from '~/.server/domain/repositories';
import { AddressValidationHealthCheck } from '~/.server/health/address-validation-health';
import { ApplicantHealthCheck } from '~/.server/health/applicant-health';
import { ApplicationStatusHealthCheck } from '~/.server/health/application-status-health';
import { ClientFriendlyStatusHealthCheck } from '~/.server/health/client-friendly-status-health';
import { CountryHealthCheck } from '~/.server/health/country-health';
import { GovernmentInsurancePlanHealthCheck } from '~/.server/health/government-insurance-plan-health';
import { HCaptchaHealthCheck } from '~/.server/health/hcaptcha-health';
import { LetterHealthCheck } from '~/.server/health/letter-health';
import { LetterTypeHealthCheck } from '~/.server/health/letter-type-health';
import { NotificationHealthCheck } from '~/.server/health/notification-health';
import { ProvinceTerritoryStateHealthCheck } from '~/.server/health/province-territory-state-health';
import { RedisHealthCheck } from '~/.server/health/redis-health';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import type { HCaptchaRepository } from '~/.server/web/repositories';

import { createTestCacheFactory } from '../caching/fixtures/test-cache-factory';
import type { TestCacheFactory } from '../caching/fixtures/test-cache-factory';

type Dependencies = AddressValidationRepository &
  ApplicantRepository &
  ApplicationStatusRepository &
  ClientFriendlyStatusRepository &
  CountryRepository &
  GovernmentInsurancePlanRepository &
  HCaptchaRepository &
  LetterRepository &
  LetterTypeRepository &
  ProvinceTerritoryStateRepository &
  VerificationCodeRepository &
  RedisService;
const config = {
  HEALTH_CACHE_TTL: 2000,
  REDIS_USERNAME: undefined,
  REDIS_STANDALONE_HOST: 'localhost',
  REDIS_STANDALONE_PORT: 6379,
  REDIS_SENTINEL_NAME: undefined,
  REDIS_SENTINEL_HOST: 'localhost',
  REDIS_SENTINEL_PORT: 26379,
  REDIS_COMMAND_TIMEOUT_SECONDS: 5,
};
const cases = [
  { name: 'HEALTH_ADDRESS_VALIDATION', create: (dependency: Dependencies, cacheFactory: CacheFactory) => new AddressValidationHealthCheck(config, dependency, cacheFactory) },
  { name: 'HEALTH_APPLICANT', create: (dependency: Dependencies, cacheFactory: CacheFactory) => new ApplicantHealthCheck(config, dependency, cacheFactory) },
  { name: 'HEALTH_APPLICATION_STATUS', create: (dependency: Dependencies, cacheFactory: CacheFactory) => new ApplicationStatusHealthCheck(config, dependency, cacheFactory) },
  { name: 'HEALTH_CLIENT_FRIENDLY_STATUS', create: (dependency: Dependencies, cacheFactory: CacheFactory) => new ClientFriendlyStatusHealthCheck(config, dependency, cacheFactory) },
  { name: 'HEALTH_COUNTRY', create: (dependency: Dependencies, cacheFactory: CacheFactory) => new CountryHealthCheck(config, dependency, cacheFactory) },
  { name: 'HEALTH_GOVERNMENT_INSURANCE_PLAN', create: (dependency: Dependencies, cacheFactory: CacheFactory) => new GovernmentInsurancePlanHealthCheck(config, dependency, cacheFactory) },
  { name: 'HEALTH_HCAPTCHA', create: (dependency: Dependencies, cacheFactory: CacheFactory) => new HCaptchaHealthCheck(config, dependency, cacheFactory) },
  { name: 'HEALTH_LETTER', create: (dependency: Dependencies, cacheFactory: CacheFactory) => new LetterHealthCheck(config, dependency, cacheFactory) },
  { name: 'HEALTH_LETTER_TYPE', create: (dependency: Dependencies, cacheFactory: CacheFactory) => new LetterTypeHealthCheck(config, dependency, cacheFactory) },
  { name: 'HEALTH_NOTIFICATION', create: (dependency: Dependencies, cacheFactory: CacheFactory) => new NotificationHealthCheck(config, dependency, cacheFactory) },
  { name: 'HEALTH_PROVINCE_TERRITORY_STATE', create: (dependency: Dependencies, cacheFactory: CacheFactory) => new ProvinceTerritoryStateHealthCheck(config, dependency, cacheFactory) },
  { name: 'HEALTH_REDIS', create: (dependency: Dependencies, cacheFactory: CacheFactory) => new RedisHealthCheck(config, dependency, cacheFactory) },
];

describe.each(cases)('$name cache', ({ name, create }) => {
  let cacheFactory: TestCacheFactory;

  beforeEach(() => {
    vi.useFakeTimers({ now: Temporal.Instant.from('2026-11-25T00:00:00Z') });
    cacheFactory = createTestCacheFactory();
  });

  afterEach(async () => {
    await cacheFactory.close();
  });

  it('caches successful checks across abort signals until TTL expiry', async () => {
    const dependency = mock<Dependencies>();
    dependency.checkHealth.mockResolvedValue(undefined);
    dependency.ping.mockResolvedValue('PONG');
    const logger = mock<Logger>();
    vi.mocked(createLogger).mockReturnValueOnce(logger);
    const healthCheck = create(dependency, cacheFactory);
    const operation = name === 'HEALTH_REDIS' ? dependency.ping : dependency.checkHealth;

    await expect(healthCheck.check(new AbortController().signal)).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(1999);
    await expect(healthCheck.check(new AbortController().signal)).resolves.toBeUndefined();
    expect(operation).toHaveBeenCalledOnce();
    expect(operation).toHaveBeenCalledWith();

    await vi.advanceTimersByTimeAsync(2);
    await expect(healthCheck.check()).resolves.toBeUndefined();
    expect(operation).toHaveBeenCalledTimes(2);
    expect(logger.info).not.toHaveBeenCalled();
  });

  it('retries failed checks immediately and preserves their original errors', async () => {
    const dependency = mock<Dependencies>();
    dependency.checkHealth.mockResolvedValue(undefined);
    dependency.ping.mockResolvedValue('PONG');
    const healthCheck = create(dependency, cacheFactory);
    const operation = name === 'HEALTH_REDIS' ? dependency.ping : dependency.checkHealth;
    const error = new Error('Synthetic health failure');
    operation.mockRejectedValueOnce(error);

    await expect(healthCheck.check()).rejects.toBe(error);
    await expect(healthCheck.check()).resolves.toBeUndefined();
    expect(operation).toHaveBeenCalledTimes(2);
  });
});
