import { inject, injectable } from 'inversify';
import type { Container, PlanBindingInspection, PlanServiceInspection, ServiceIdentifier } from 'inversify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { createContainer } from '~/.server/app-container';
import { TYPES } from '~/.server/constants';
import type { UserContext } from '~/.server/context/user-context';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { ATTR_CDCP_USER_ID } from '~/.server/logging/log-attributes';

import { configureContainerTestEnv, containerTestEnvs, resolveRequestServices, restoreContainerTestEnv, runInRequest } from './fixtures/app-container-fixture';

function createUser(id: string): UserContext {
  return { id, mocked: false, sin: '999999998' };
}

function describeId(id: ServiceIdentifier): string {
  if (typeof id === 'symbol') {
    return id.description ?? String(id);
  }

  return typeof id === 'function' ? id.name : String(id);
}

function bindingsOf(service: PlanServiceInspection | undefined): readonly PlanBindingInspection[] {
  if (service === undefined) {
    return [];
  }

  if (service.isMultiple) {
    return service.bindings;
  }

  return service.binding === undefined ? [] : [service.binding];
}

function childBindingsOf(binding: PlanBindingInspection): PlanBindingInspection[] {
  switch (binding.type) {
    case 'Instance':
      return [...binding.constructorArguments, ...binding.properties.values()].flatMap(bindingsOf);
    case 'ResolvedValue':
      return binding.arguments.flatMap(bindingsOf);
    case 'ServiceRedirection':
      return [...bindingsOf(binding.redirection)];
    default:
      return [];
  }
}

/**
 * Reports paths from singletons to the request user or opaque bindings.
 */
function findScopeViolations(container: Container, roots: readonly ServiceIdentifier[] = Object.values(TYPES)) {
  const captures = new Set<string>();
  const opaqueBindings = new Set<string>();

  function visit(binding: PlanBindingInspection, singletonPaths: readonly string[]): void {
    const label = describeId(binding.serviceIdentifier);
    const paths = singletonPaths.map((path) => `${path} -> ${label}`);

    if ('scope' in binding && binding.scope === 'Singleton') {
      paths.push(label);
    }

    if (binding.serviceIdentifier === TYPES.AuthUser) {
      paths.forEach((path) => captures.add(path));
    } else if (binding.type === 'DynamicValue' || binding.type === 'Factory') {
      paths.forEach((path) => opaqueBindings.add(`${path} (${binding.type})`));
    } else {
      childBindingsOf(binding).forEach((child) => visit(child, paths));
    }
  }

  for (const id of roots) {
    // Some bindings are conditional and can be absent. Other planning errors must fail the test.
    const { root } = container.inspectCurrentPlan(id, { isMultiple: true, optional: true });
    bindingsOf(root).forEach((binding) => visit(binding, []));
  }

  return { captures: [...captures].toSorted(), opaqueBindings: [...opaqueBindings].toSorted() };
}

describe('application container scopes', () => {
  const logger = mock<Logger>();

  beforeEach(() => {
    vi.mocked(createLogger).mockReturnValue(logger);
    configureContainerTestEnv();
  });

  afterEach(() => {
    vi.clearAllMocks();
    restoreContainerTestEnv();
  });

  it.each(containerTestEnvs)('never lets a singleton capture the request user (%o)', (env) => {
    configureContainerTestEnv(env);
    const container = createContainer();

    expect(container.inspectCurrentPlan(TYPES.AuthUser).root).toMatchObject({ binding: { scope: 'Transient', type: 'DynamicValue' } });
    expect(findScopeViolations(container)).toEqual({ captures: [], opaqueBindings: [] });
  });

  it('detects request-user capture when injection is combined with a singleton default', () => {
    const { captures } = findScopeViolations(createContainer('Singleton'));

    expect(captures).toContain('AuditService -> AuthUser');
    expect(captures).toContain('SecurityHandler -> HCaptchaValidator -> HCaptchaService -> AuditService -> AuthUser');
  });

  it('detects singletons nested under transient roots and opaque factories they reach', () => {
    const container = createContainer();
    const opaqueFactory = Symbol('OpaqueFactory');

    @injectable()
    class NestedSingleton {
      readonly user: UserContext | undefined;
      readonly opaqueValue: unknown;

      constructor(@inject(TYPES.AuthUser) user: UserContext | undefined, @inject(opaqueFactory) opaqueValue: unknown) {
        this.user = user;
        this.opaqueValue = opaqueValue;
      }
    }

    const transientRoot = Symbol('TransientRoot');
    container.bind(transientRoot).toResolvedValue((nested: NestedSingleton) => nested, [NestedSingleton]);
    container.bind(NestedSingleton).toSelf().inSingletonScope();
    container.bind(opaqueFactory).toDynamicValue((context) => context.get(TYPES.AuditService));

    expect(findScopeViolations(container, [transientRoot])).toEqual({
      captures: ['NestedSingleton -> AuthUser'],
      opaqueBindings: ['NestedSingleton -> OpaqueFactory (DynamicValue)'],
    });
  });

  it('fails to inspect a graph with a missing required dependency', () => {
    const container = createContainer();
    const root = Symbol('BrokenRoot');
    const missing = Symbol('MissingDependency');
    container.bind(root).toResolvedValue((dependency: unknown) => dependency, [missing]);

    expect(() => findScopeViolations(container, [root])).toThrow('MissingDependency');
  });

  it('keeps lifecycle hooks, opaque factories and container injection out of container modules', async () => {
    const { readdir, readFile } = await import('node:fs/promises');
    const directory = new URL('../../app/.server/container-modules/', import.meta.url);
    const sources = await Promise.all((await readdir(directory)).map(async (file) => await readFile(new URL(file, directory), 'utf8')));

    expect(sources.join('\n')).not.toMatch(/\.(onActivation|onDeactivation|onPlan|toFactory|toProvider)\s*\(|\bContainer\b\s*\)/);
  });

  it('injects each concurrent request user and anonymous outside requests', async () => {
    const container = createContainer();
    let releaseFirst!: () => void;
    const secondResolved = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    await Promise.all([
      runInRequest(createUser('first-user'), async () => {
        const auditService = container.get(TYPES.AuditService);
        await secondResolved;
        auditService.createAudit('letters.get');
      }),
      runInRequest(createUser('second-user'), () => {
        container.get(TYPES.AuditService).createAudit('letters.get');
        releaseFirst();
      }),
      runInRequest(undefined, () => container.get(TYPES.AuditService).createAudit('letters.get')),
    ]);
    container.get(TYPES.AuditService).createAudit('letters.get');

    expect(container.get(TYPES.AuthUser)).toBeUndefined();
    expect(logger.audit.mock.calls).toEqual(['second-user', 'anonymous', 'first-user', 'anonymous'].map((id) => ['Audit event recorded', expect.objectContaining({ [ATTR_CDCP_USER_ID]: id })]));
  });

  it('shares long-lived infrastructure and rebuilds request graphs', async () => {
    const container = createContainer();

    const [first, second] = await Promise.all(
      ['first-user', 'second-user'].map(
        async (id) =>
          await runInRequest(createUser(id), () => {
            resolveRequestServices(container);
            return {
              appIdentityClient: container.get(TYPES.AppIdentityClient),
              applicationYearService: container.get(TYPES.ApplicationYearService),
              cacheFactory: container.get(TYPES.CacheFactory),
              letterService: container.get(TYPES.LetterService),
              serverConfig: container.get(TYPES.ServerConfig),
            };
          }),
      ),
    );

    expect(second?.appIdentityClient).toBe(first?.appIdentityClient);
    expect(second?.applicationYearService).toBe(first?.applicationYearService);
    expect(second?.cacheFactory).toBe(first?.cacheFactory);
    expect(second?.serverConfig).toBe(first?.serverConfig);
    expect(second?.letterService).not.toBe(first?.letterService);
  });
});
