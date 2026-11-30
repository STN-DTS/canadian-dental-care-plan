import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DefaultBuildInfoService } from '~/.server/core/build-info-service';

import { createTestCacheFactory } from '../caching/fixtures/test-cache-factory';
import type { TestCacheFactory } from '../caching/fixtures/test-cache-factory';

describe('DefaultBuildInfoService cache', () => {
  let cacheFactory: TestCacheFactory;

  beforeEach(() => {
    cacheFactory = createTestCacheFactory();
  });

  afterEach(async () => {
    await cacheFactory.close();
  });

  it('returns stable build info without sharing another instance configuration', async () => {
    const config = { BUILD_DATE: '2026-11-25', BUILD_ID: 'first', BUILD_REVISION: 'revision', BUILD_VERSION: 'version' };
    const service = new DefaultBuildInfoService(config, cacheFactory);
    const first = await service.getBuildInfo();

    expect(await service.getBuildInfo()).toBe(first);
    expect(first).toEqual({ buildDate: config.BUILD_DATE, buildId: 'first', buildRevision: 'revision', buildVersion: 'version' });

    const otherService = new DefaultBuildInfoService({ ...config, BUILD_ID: 'other' }, cacheFactory);
    expect((await otherService.getBuildInfo()).buildId).toBe('other');
    expect(await otherService.getBuildInfo()).not.toBe(first);
  });
});
