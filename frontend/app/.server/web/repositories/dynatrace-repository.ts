import { Redacted } from 'effect';
import { inject, injectable } from 'inversify';

import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import type { HttpClient } from '~/.server/http/http-client';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { Traced } from '~/.server/observability/decorator';
import { throwAppError } from '~/.server/utils/error-utils';
import { ErrorCodes } from '~/errors/error-codes';
import { expandTemplate } from '~/utils/string-utils';

export interface DynatraceRepository {
  /**
   * Retrieves the Dynatrace Real User Monitoring (RUM) script.
   *
   * @returns A promise that resolves to the RUM script content as a string, or `null` if the RUM script uri cannot be found.
   */
  findDynatraceRumScript(): Promise<string | null>;
}

@injectable()
export class DefaultDynatraceRepository implements DynatraceRepository {
  private readonly log: Logger;
  private readonly serverConfig: Pick<ServerConfig, 'HTTP_PROXY_URL' | 'DYNATRACE_API_RUM_SCRIPT_TOKEN' | 'DYNATRACE_API_RUM_SCRIPT_URI'>;
  private readonly httpClient: HttpClient;

  constructor(@inject(TYPES.ServerConfig) serverConfig: Pick<ServerConfig, 'HTTP_PROXY_URL' | 'DYNATRACE_API_RUM_SCRIPT_TOKEN' | 'DYNATRACE_API_RUM_SCRIPT_URI'>, @inject(TYPES.HttpClient) httpClient: HttpClient) {
    this.log = createLogger('DefaultDynatraceRepository');
    this.serverConfig = serverConfig;
    this.httpClient = httpClient;
  }

  @Traced()
  async findDynatraceRumScript(): Promise<string | null> {
    this.log.trace('Fetching Dynatrace RUM script.');

    if (this.serverConfig.DYNATRACE_API_RUM_SCRIPT_URI === undefined) {
      this.log.debug('DYNATRACE_API_RUM_SCRIPT_URI is undefined; returning null');
      return null;
    }

    const retrieveRumScriptUrl = new URL(expandTemplate(this.serverConfig.DYNATRACE_API_RUM_SCRIPT_URI, { token: this.serverConfig.DYNATRACE_API_RUM_SCRIPT_TOKEN ? Redacted.value(this.serverConfig.DYNATRACE_API_RUM_SCRIPT_TOKEN) : '' }));
    this.log.debug('Dynatrace RUM script request URL generated');

    const response = await this.httpClient.instrumentedFetch('http.client.dynatrace-api.retrieve-rum-script.gets', retrieveRumScriptUrl, { proxyUrl: this.serverConfig.HTTP_PROXY_URL });

    if (!response.ok) {
      // Drain the response without exporting its body.
      await response.text();
      throwAppError('RUM script retrieval failed.', ErrorCodes.API_RUM_SCRIPT_FIND_FAILED);
    }

    const script = await response.text();
    this.log.trace('Dynatrace RUM script retrieved');
    return script;
  }
}
