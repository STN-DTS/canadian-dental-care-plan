import { Container } from 'inversify';
import { afterAll, beforeAll, it, vi } from 'vitest';

import { createContainer } from '~/.server/app-container';
import { DefaultCacheFactory } from '~/.server/caching/cache-factory';
import { TYPES } from '~/.server/constants';
import type { UserContext } from '~/.server/context/user-context';
import { ATTR_CDCP_USER_ID } from '~/.server/logging/log-attributes';
import { DefaultLogger } from '~/.server/logging/logger-default';

import { createTestCacheFactory } from './caching/fixtures/test-cache-factory';
import { configureContainerTestEnv, resolveRequestServices, restoreContainerTestEnv, runInRequest } from './fixtures/app-container-fixture';

// Real logger at the production default level; transports are silenced so formatting and level filtering are measured without I/O.
vi.mock(import('~/.server/logging'), async () => {
  const [{ DefaultLogger }, { defaultsConfig }, { createWinstonInstance }] = await Promise.all([import('~/.server/logging/logger-default'), import('~/.server/logging/logging-config'), import('~/.server/logging/winston-factory')]);
  const winston = createWinstonInstance({ ...defaultsConfig, LOG_LEVEL: 'info', AUDIT_LOG_ENABLED: false });

  for (const transport of winston.transports) {
    transport.silent = true;
  }

  return { createLogger: (label: string) => new DefaultLogger(winston, label) };
});

const cacheFactory = createTestCacheFactory();
const user: UserContext = { id: 'benchmark-user', mocked: false, sin: '999999998' };

beforeAll(() => {
  configureContainerTestEnv();
  vi.spyOn(DefaultCacheFactory.prototype, 'getGlobalCache').mockImplementation(cacheFactory.getGlobalCache);
});

afterAll(async () => {
  await cacheFactory.close();
  vi.restoreAllMocks();
  restoreContainerTestEnv();
});

function createChildContainer(parent: Container): Container {
  const child = new Container({ parent });
  child.bind(TYPES.AuthUser).toConstantValue(user);
  return child;
}

for (const resolutions of [1, 3]) {
  it(`request context + ${resolutions} graph resolution(s) + audit`, { timeout: 30_000 }, async ({ bench }) => {
    const run = (getContainer: () => Container) => async () =>
      await runInRequest(user, () => {
        const container = getContainer();

        for (let i = 0; i < resolutions; i++) {
          resolveRequestServices(container);
        }

        container.get(TYPES.AuditService).createAudit('letters.get');
      });

    const singletonRoot = createContainer('Singleton');
    const transientRoot = createContainer('Transient');

    // Warm the baseline with a user. It will keep that user regardless of later requests.
    await runInRequest(user, () => resolveRequestServices(singletonRoot));
    resolveRequestServices(transientRoot);

    const audit = vi.spyOn(DefaultLogger.prototype, 'audit');

    try {
      await run(() => transientRoot)();
      // No ambient user: the audit actor must come from the child binding.
      await runInRequest(undefined, () => createChildContainer(transientRoot).get(TYPES.AuditService).createAudit('letters.get'));

      const actors = audit.mock.calls.map(([, attributes]: readonly unknown[]) => (attributes !== null && typeof attributes === 'object' ? Reflect.get(attributes, ATTR_CDCP_USER_ID) : undefined));

      if (actors.length !== 2 || actors.some((actor) => actor !== user.id)) {
        throw new Error('A transient benchmark variant did not inject the request user into AuditService.');
      }
    } finally {
      audit.mockRestore();
    }

    await bench.compare(
      bench(
        'Singleton default (baseline, captures first user)',
        run(() => singletonRoot),
      ),
      bench(
        'Transient + child container',
        run(() => createChildContainer(transientRoot)),
      ),
      bench(
        'Transient + dynamic AuthUser',
        run(() => transientRoot),
      ),
      { time: 1500, warmupTime: 500, iterations: 100 },
    );
  });
}
