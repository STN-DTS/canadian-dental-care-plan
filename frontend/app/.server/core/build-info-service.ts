import { inject, injectable } from 'inversify';

import type { CacheFactory } from '~/.server/caching/cache-factory';
import type { LocalCache } from '~/.server/caching/local-cache';
import type { ClientConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { ATTR_CDCP_BUILD_DATE, ATTR_CDCP_BUILD_ID, ATTR_CDCP_BUILD_REVISION, ATTR_CDCP_BUILD_VERSION } from '~/.server/logging/log-attributes';

export interface BuildInfo {
  buildDate: string;
  buildId: string;
  buildRevision: string;
  buildVersion: string;
}

export interface BuildInfoService {
  getBuildInfo(): Promise<BuildInfo>;
}

type DefaultBuildInfoService_ClientConfig = Pick<ClientConfig, 'BUILD_DATE' | 'BUILD_ID' | 'BUILD_REVISION' | 'BUILD_VERSION'>;

@injectable()
export class DefaultBuildInfoService implements BuildInfoService {
  private readonly log: Logger;

  private readonly clientConfig: DefaultBuildInfoService_ClientConfig;
  private readonly buildInfoCache: LocalCache<BuildInfo>;

  constructor(@inject(TYPES.ClientConfig) clientConfig: DefaultBuildInfoService_ClientConfig, @inject(TYPES.CacheFactory) cacheFactory: CacheFactory) {
    this.log = createLogger('DefaultBuildInfoService');
    this.buildInfoCache = cacheFactory.createLocalCache<BuildInfo>({ maxItems: 1 });
    this.clientConfig = clientConfig;
  }

  async getBuildInfo(): Promise<BuildInfo> {
    return await this.buildInfoCache.getOrSet('', () => this.createBuildInfo());
  }

  private createBuildInfo(): BuildInfo {
    this.log.debug('Getting application build info');

    const buildInfo: BuildInfo = {
      buildDate: this.clientConfig.BUILD_DATE,
      buildId: this.clientConfig.BUILD_ID,
      buildRevision: this.clientConfig.BUILD_REVISION,
      buildVersion: this.clientConfig.BUILD_VERSION,
    };

    this.log.debug('Application build info retrieved', {
      [ATTR_CDCP_BUILD_DATE]: buildInfo.buildDate,
      [ATTR_CDCP_BUILD_ID]: buildInfo.buildId,
      [ATTR_CDCP_BUILD_REVISION]: buildInfo.buildRevision,
      [ATTR_CDCP_BUILD_VERSION]: buildInfo.buildVersion,
    });
    return buildInfo;
  }
}
