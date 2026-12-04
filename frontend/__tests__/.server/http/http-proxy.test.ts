import { afterEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { closeProxyAgents, getProxyAgent } from '~/.server/http/http-proxy';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { hasSingleton, singleton } from '~/.server/utils/instance-registry';

describe('http-proxy', () => {
  afterEach(async () => {
    await closeProxyAgents();
  });

  it('reuses ProxyAgent instances per normalized proxy URL and timeout', () => {
    const first = getProxyAgent('http://proxy.example.test:8080', 5000);
    const sameNormalized = getProxyAgent('http://proxy.example.test:8080/', 5000);
    const differentTimeout = getProxyAgent('http://proxy.example.test:8080', 10000);

    expect(sameNormalized).toBe(first);
    expect(differentTimeout).not.toBe(first);
    expect(singleton('httpProxyAgents').size).toBe(2);
  });

  it('logs proxy origin without credentials when creating and reusing agents', () => {
    const log = mock<Logger>();
    vi.mocked(createLogger).mockReturnValue(log);

    getProxyAgent('http://user-canary:pass-canary@proxy.example.test:8080', 5000);
    getProxyAgent('http://user-canary:pass-canary@proxy.example.test:8080/', 5000);

    expect(log.debug).toHaveBeenCalledExactlyOnceWith('Created HTTP proxy agent', {
      'cdcp.proxy.url': 'http://proxy.example.test:8080',
      'cdcp.proxy.tls_timeout_ms': 5000,
    });
    expect(log.trace).toHaveBeenCalledExactlyOnceWith('Reusing HTTP proxy agent', {
      'cdcp.proxy.url': 'http://proxy.example.test:8080',
      'cdcp.proxy.tls_timeout_ms': 5000,
    });
    expect(JSON.stringify([log.debug.mock.calls, log.trace.mock.calls])).not.toContain('canary');
  });

  it('closes all cached proxy agents on shutdown and creates fresh ones afterward', async () => {
    const first = getProxyAgent('http://proxy.example.test:8080', 5000);
    const second = getProxyAgent('http://proxy.example.test:8080', 10000);
    const firstCloseSpy = vi.spyOn(first, 'close');
    const secondCloseSpy = vi.spyOn(second, 'close');

    await closeProxyAgents();

    expect(firstCloseSpy).toHaveBeenCalled();
    expect(secondCloseSpy).toHaveBeenCalled();
    expect(hasSingleton('httpProxyAgents')).toBe(false);

    const recreated = getProxyAgent('http://proxy.example.test:8080', 5000);
    expect(recreated).not.toBe(first);
  });
});
