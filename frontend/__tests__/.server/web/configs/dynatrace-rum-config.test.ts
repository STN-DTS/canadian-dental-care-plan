import { Container } from 'inversify';
import { assert, describe, expect, it } from 'vitest';

import { TYPES } from '~/.server/constants';
import { DynatraceRumConfig } from '~/.server/web/configs/dynatrace-rum-config';
import { dynatraceRumConfigSchema } from '~/.server/web/configs/dynatrace-rum-config-schema';

describe('dynatraceRumConfigSchema & DynatraceRumConfig', () => {
  it('defaults to disabled when DYNATRACE_RUM_ENABLED is unset or false', () => {
    const unsetResult = dynatraceRumConfigSchema.parse({});
    expect(unsetResult).toEqual({ DYNATRACE_RUM_ENABLED: 'false' });

    const falseResult = dynatraceRumConfigSchema.parse({ DYNATRACE_RUM_ENABLED: 'false' });
    expect(falseResult).toEqual({ DYNATRACE_RUM_ENABLED: 'false' });

    const config = new DynatraceRumConfig({ HTTP_PROXY_URL: undefined, ...unsetResult });
    expect(config.enabled).toBe(false);
    expect(config.settings).toEqual({ enabled: false });
  });

  it('validates enabled config from a single DYNATRACE_RUM_SCRIPT_URI and derives origin, IDs, and /bf/ beacon URL', () => {
    const parsed = dynatraceRumConfigSchema.parse({
      DYNATRACE_RUM_ENABLED: 'true',
      DYNATRACE_RUM_SCRIPT_URI: 'https://dynatrace.prod-dp.admin.dts-stn.com/jstag/managed/676a0299-9802-4933-99d4-481318a557db/4ea9adea09b9c11e_complete.js',
    });

    const config = new DynatraceRumConfig({ HTTP_PROXY_URL: 'http://squid.internal:3128', ...parsed });

    expect(config.enabled).toBe(true);
    assert(config.settings.enabled);
    expect(config.settings.managedOrigin).toBe('https://dynatrace.prod-dp.admin.dts-stn.com');
    expect(config.settings.environmentId).toBe('676a0299-9802-4933-99d4-481318a557db');
    expect(config.settings.applicationId).toBe('4ea9adea09b9c11e');
    expect(config.settings.clusterId).toBe('managed');
    expect(config.settings.completeScriptUrl.href).toBe('https://dynatrace.prod-dp.admin.dts-stn.com/jstag/managed/676a0299-9802-4933-99d4-481318a557db/4ea9adea09b9c11e_complete.js');
    expect(config.settings.beaconUrl.href).toBe('https://dynatrace.prod-dp.admin.dts-stn.com/bf/676a0299-9802-4933-99d4-481318a557db');
    expect(config.settings.httpProxyUrl).toBe('http://squid.internal:3128');
    expect(config.settings.agentCacheTtlSeconds).toBe(3600);
    expect(config.settings.beaconMaxBodyBytes).toBe(256 * 1024);
    expect(config.settings.beaconMaxInFlight).toBe(8);
    expect(config.settings.proxyTimeoutMs).toBe(2000);
  });

  it('rejects invalid discriminator values, non-HTTPS URLs, wrong path/ID formats, query strings, fragments, or credentials', () => {
    expect(dynatraceRumConfigSchema.safeParse({ DYNATRACE_RUM_ENABLED: 'yes' }).success).toBe(false);
    expect(dynatraceRumConfigSchema.safeParse({ DYNATRACE_RUM_ENABLED: 'true' }).success).toBe(false);

    for (const invalidUri of [
      'http://dynatrace.internal/jstag/managed/676a0299-9802-4933-99d4-481318a557db/4ea9adea09b9c11e_complete.js',
      'https://dynatrace.internal/e/676a0299-9802-4933-99d4-481318a557db/api/v1/rum/jsTag/APPLICATION-4EA9ADEA09B9C11E',
      'https://dynatrace.internal/jstag/managed/not-a-uuid/4ea9adea09b9c11e_complete.js',
      'https://dynatrace.internal/jstag/managed/676a0299-9802-4933-99d4-481318a557db/not-hex_complete.js',
      'https://dynatrace.internal/jstag/managed/676a0299-9802-4933-99d4-481318a557db/4EA9ADEA09B9C11E_complete.js',
      'https://dynatrace.internal/jstag/managed/676a0299-9802-4933-99d4-481318a557db/4ea9adea09b9c11e_complete.js?foo=1',
      'https://dynatrace.internal/jstag/managed/676a0299-9802-4933-99d4-481318a557db/4ea9adea09b9c11e_complete.js#frag',
      'https://user:pass@dynatrace.internal/jstag/managed/676a0299-9802-4933-99d4-481318a557db/4ea9adea09b9c11e_complete.js',
    ]) {
      expect(dynatraceRumConfigSchema.safeParse({ DYNATRACE_RUM_ENABLED: 'true', DYNATRACE_RUM_SCRIPT_URI: invalidUri }).success).toBe(false);
    }
  });

  it('resolves through Inversify DI via TYPES.DynatraceRumConfig', () => {
    const parsed = dynatraceRumConfigSchema.parse({
      DYNATRACE_RUM_ENABLED: 'true',
      DYNATRACE_RUM_SCRIPT_URI: 'https://dynatrace.internal/jstag/cluster42/21a07aef-852b-4d9b-aa87-ee5f8b79f8c9/ea7c4b59f27d43eb_complete.js',
    });
    const container = new Container();
    container.bind(TYPES.ServerConfig).toConstantValue({ HTTP_PROXY_URL: undefined, ...parsed } as never);
    container.bind(TYPES.DynatraceRumConfig).to(DynatraceRumConfig);

    const resolved = container.get(TYPES.DynatraceRumConfig);
    expect(resolved).toBeInstanceOf(DynatraceRumConfig);
    expect(resolved.settings).toMatchObject({
      enabled: true,
      managedOrigin: 'https://dynatrace.internal',
      clusterId: 'cluster42',
      environmentId: '21a07aef-852b-4d9b-aa87-ee5f8b79f8c9',
      applicationId: 'ea7c4b59f27d43eb',
    });
  });
});
