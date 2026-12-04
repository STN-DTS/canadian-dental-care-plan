import { ProxyAgent } from 'undici';

import { createLogger } from '~/.server/logging';
import { ATTR_CDCP_PROXY_TLS_TIMEOUT_MS, ATTR_CDCP_PROXY_URL } from '~/.server/logging/log-attributes';
import { deleteSingleton, hasSingleton, singleton } from '~/.server/utils/instance-registry';

/**
 * Returns a cached undici `ProxyAgent` for the normalized proxy URL and TLS timeout.
 */
export function getProxyAgent(proxyUrl: string, proxyTlsTimeout: number): ProxyAgent {
  const log = createLogger('http-proxy');
  const normalizedProxyUrl = new URL(proxyUrl);
  const agents = singleton('httpProxyAgents', () => new Map<string, ProxyAgent>());
  const cacheKey = `${normalizedProxyUrl.href}\0${proxyTlsTimeout}`;
  let agent = agents.get(cacheKey);

  if (!agent) {
    agent = new ProxyAgent({ uri: normalizedProxyUrl.href, proxyTls: { timeout: proxyTlsTimeout } });
    agents.set(cacheKey, agent);
    log.debug('Created HTTP proxy agent', {
      [ATTR_CDCP_PROXY_URL]: normalizedProxyUrl.origin,
      [ATTR_CDCP_PROXY_TLS_TIMEOUT_MS]: proxyTlsTimeout,
    });
  } else {
    log.trace('Reusing HTTP proxy agent', {
      [ATTR_CDCP_PROXY_URL]: normalizedProxyUrl.origin,
      [ATTR_CDCP_PROXY_TLS_TIMEOUT_MS]: proxyTlsTimeout,
    });
  }

  return agent;
}

/**
 * Gracefully closes all cached HTTP proxy agents and clears the registry.
 */
export async function closeProxyAgents(): Promise<void> {
  if (!hasSingleton('httpProxyAgents')) {
    return;
  }

  const log = createLogger('http-proxy');
  const agents = singleton('httpProxyAgents');
  deleteSingleton('httpProxyAgents');

  if (agents.size === 0) {
    return;
  }

  log.info('Closing HTTP proxy agents');
  const results = await Promise.allSettled([...agents.values()].map(async (agent) => await agent.close()));
  const rejected = results.find((result) => result.status === 'rejected');

  if (rejected) {
    throw rejected.reason;
  }

  log.info('HTTP proxy agents closed');
}
