import { RouterContextProvider } from 'react-router';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { AppContainerProvider } from '~/.server/app-container-provider';
import { appContext } from '~/.server/context/app-context';
import { DefaultBuildInfoService } from '~/.server/core/build-info-service';
import type { Session } from '~/.server/web/session';
import { loader } from '~/routes/api/buildinfo';

import { createTestCacheFactory } from '../../.server/caching/fixtures/test-cache-factory';
import type { TestCacheFactory } from '../../.server/caching/fixtures/test-cache-factory';

describe('buildinfo API loader', () => {
  let cacheFactory: TestCacheFactory;

  beforeEach(() => {
    cacheFactory = createTestCacheFactory();
  });

  afterEach(async () => {
    await cacheFactory.close();
  });

  it('awaits build information before serializing the image tag and response', async () => {
    const service = new DefaultBuildInfoService(
      {
        BUILD_DATE: '2026-07-01T00:00:00Z',
        BUILD_ID: '123',
        BUILD_REVISION: 'revision',
        BUILD_VERSION: '1.0.0',
      },
      cacheFactory,
    );
    const appContainer = mock<AppContainerProvider>();
    appContainer.get.mockReturnValue(service);
    const context = new RouterContextProvider();
    context.set(appContext, { appContainer, session: mock<Session>() });
    const url = new URL('https://example.com/api/buildinfo');

    const response = await loader({ context, params: {}, request: new Request(url), url, pattern: '/api/buildinfo' });

    expect(await response.json()).toEqual({
      buildDate: '2026-07-01T00:00:00Z',
      buildId: '123',
      buildRevision: 'revision',
      buildVersion: '1.0.0',
      imageTag: '1.0.0-revision-123',
    });
  });
});
