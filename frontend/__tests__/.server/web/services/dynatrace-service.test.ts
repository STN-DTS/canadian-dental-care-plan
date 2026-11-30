import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { CacheFactory } from '~/.server/caching/cache-factory';
import { DefaultDynatraceDtoMapper } from '~/.server/web/mappers/dynatrace-dto-mapper';
import type { DynatraceRepository } from '~/.server/web/repositories';
import { DefaultDynatraceService } from '~/.server/web/services/dynatrace-service';

import { createTestCacheFactory } from '../../caching/fixtures/test-cache-factory';
import type { TestCacheFactory } from '../../caching/fixtures/test-cache-factory';

function createService(cacheFactory: CacheFactory) {
  const repository = mock<DynatraceRepository>();
  const service = new DefaultDynatraceService(
    new DefaultDynatraceDtoMapper(),
    repository,
    {
      DYNATRACE_API_RUM_SCRIPT_URI_CACHE_TTL_SECONDS: 2,
      DYNATRACE_API_RUM_SCRIPT_URI: 'https://example.com/rum-script',
      DYNATRACE_API_RUM_SCRIPT_TOKEN: undefined,
    },
    cacheFactory,
  );
  return { repository, service };
}

describe('DefaultDynatraceService cache', () => {
  let cacheFactory: TestCacheFactory;

  beforeEach(() => {
    vi.useFakeTimers({ now: Temporal.Instant.from('2026-11-25T00:00:00Z') });
    cacheFactory = createTestCacheFactory();
  });

  afterEach(async () => {
    await cacheFactory.close();
    vi.useRealTimers();
  });

  it('refreshes the cached script after the configured TTL in seconds', async () => {
    const { repository, service } = createService(cacheFactory);
    repository.findDynatraceRumScript.mockResolvedValueOnce('<script src="/first.js" data-dtconfig="first"></script>').mockResolvedValueOnce('<script src="/second.js" data-dtconfig="second"></script>');

    const first = await service.findDynatraceRumScript();
    expect(first).toEqual({ src: '/first.js', 'data-dtconfig': 'first' });

    await vi.advanceTimersByTimeAsync(1999);
    await expect(service.findDynatraceRumScript()).resolves.toEqual(first);
    expect(repository.findDynatraceRumScript).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(2);
    await expect(service.findDynatraceRumScript()).resolves.toEqual({ src: '/second.js', 'data-dtconfig': 'second' });
    expect(repository.findDynatraceRumScript).toHaveBeenCalledTimes(2);
  });

  it('caches failed retrievals until TTL expiry, then retries', async () => {
    const { repository, service } = createService(cacheFactory);
    repository.findDynatraceRumScript.mockRejectedValueOnce(new Error('Synthetic retrieval failure')).mockResolvedValueOnce('<script src="/recovered.js" data-dtconfig="recovered"></script>');

    await expect(service.findDynatraceRumScript()).resolves.toBeNull();

    await vi.advanceTimersByTimeAsync(1999);
    await expect(service.findDynatraceRumScript()).resolves.toBeNull();
    expect(repository.findDynatraceRumScript).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(2);
    await expect(service.findDynatraceRumScript()).resolves.toEqual({ src: '/recovered.js', 'data-dtconfig': 'recovered' });
    expect(repository.findDynatraceRumScript).toHaveBeenCalledTimes(2);
  });

  it('expires cached not-found results', async () => {
    const { repository, service } = createService(cacheFactory);
    repository.findDynatraceRumScript.mockResolvedValueOnce(null).mockResolvedValueOnce('<script src="/available.js" data-dtconfig="available"></script>');

    await expect(service.findDynatraceRumScript()).resolves.toBeNull();

    await vi.advanceTimersByTimeAsync(1999);
    await expect(service.findDynatraceRumScript()).resolves.toBeNull();
    expect(repository.findDynatraceRumScript).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(2);
    await expect(service.findDynatraceRumScript()).resolves.toEqual({ src: '/available.js', 'data-dtconfig': 'available' });
    expect(repository.findDynatraceRumScript).toHaveBeenCalledTimes(2);
  });

  it('does not reuse a script from another configured endpoint', async () => {
    const { repository, service } = createService(cacheFactory);
    repository.findDynatraceRumScript.mockResolvedValue('<script src="/first.js" data-dtconfig="first"></script>');
    await service.findDynatraceRumScript();

    const otherRepository = mock<DynatraceRepository>();
    otherRepository.findDynatraceRumScript.mockResolvedValue('<script src="/other.js" data-dtconfig="other"></script>');
    const otherService = new DefaultDynatraceService(
      new DefaultDynatraceDtoMapper(),
      otherRepository,
      {
        DYNATRACE_API_RUM_SCRIPT_URI_CACHE_TTL_SECONDS: 2,
        DYNATRACE_API_RUM_SCRIPT_URI: 'https://example.com/other-rum-script',
        DYNATRACE_API_RUM_SCRIPT_TOKEN: undefined,
      },
      cacheFactory,
    );

    await expect(otherService.findDynatraceRumScript()).resolves.toEqual({ src: '/other.js', 'data-dtconfig': 'other' });
    expect(otherRepository.findDynatraceRumScript).toHaveBeenCalledOnce();
  });
});
