import { Option, Redacted } from 'effect';
import { Container } from 'inversify';
import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { DefaultAccountMapperRepository, MockAccountMapperRepository } from '~/.server/auth/account-mapper-repository';
import { AccountMapperRepositoryDefaultConfig } from '~/.server/auth/account-mapper-repository-default-config';
import type { AuthProvider } from '~/.server/auth/auth-provider-config-schema';
import { DefaultAuthSessionIndex } from '~/.server/auth/auth-session-index';
import { DefaultAuthSessionRefreshService } from '~/.server/auth/auth-session-refresh-service';
import { IsamsAuthClient } from '~/.server/auth/isams-auth-client';
import { RaoidcAuthClient } from '~/.server/auth/raoidc-auth-client';
import { RaoidcAuthClientConfig } from '~/.server/auth/raoidc-auth-client-config';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import { createHealthContainerModule } from '~/.server/container-modules/health-container-module';
import { createMappersContainerModule } from '~/.server/container-modules/mappers-container-module';
import { createRepositoriesContainerModule } from '~/.server/container-modules/repositories-container-module';
import { createServicesContainerModule } from '~/.server/container-modules/services-container-module';
import { createWebContainerModule } from '~/.server/container-modules/web-container-module';
import { AccountMapperHealthCheck } from '~/.server/health';
import type { HttpClient } from '~/.server/http/http-client';
import { OidcSessionValidator, RaoidcSessionValidator } from '~/.server/web/validators';

import { createTestCacheFactory } from '../caching/fixtures/test-cache-factory';

type AccountMapperProvider = Extract<ServerConfig, { AUTH_PROVIDER: 'isams' }>['INTEROP_ACCOUNT_MAPPER_PROVIDER'];

function createContainer(authProvider: AuthProvider, accountMapperProvider: AccountMapperProvider = 'default') {
  const serverConfig = {
    AUTH_PROVIDER: authProvider,
    AUTH_RAOIDC_BASE_URL: 'https://auth.example.test',
    AUTH_RAOIDC_CLIENT_ID: 'client-id',
    AUTH_RAOIDC_METADATA_CACHE_TTL_SECONDS: 600,
    AUTH_JWT_PRIVATE_KEY: Redacted.make('private-key'),
    AUTH_LOGOUT_REDIRECT_URL: 'https://auth.example.test/logout',
    AUTH_ISAMS_ISSUER_URL: 'https://isams.example.test/oauth2',
    AUTH_ISAMS_DISCOVERY_CACHE_TTL_SECONDS: 0,
    AUTH_ISAMS_CLIENT_ID: 'cdcp-isams-client',
    AUTH_ISAMS_SIGNING_KEY_ID: 'cdcp-isams-test-sig',
    AUTH_ISAMS_ENCRYPTION_PRIVATE_KEY: Redacted.make('encryption-private-key'),
    AUTH_ISAMS_SCOPE: 'openid profile email',
    AUTH_ISAMS_CLIENT_ASSERTION_AUDIENCE: 'token-endpoint',
    ENABLED_FEATURES: [],
    ENABLED_MOCKS: ['cct', 'code-tables', 'evidentiary-document', 'gc-notify', 'power-platform', 'profile', 'status-check', 'wsaddress'],
    HEALTH_CACHE_TTL: 10_000,
    INTEROP_ACCOUNT_MAPPER_PROVIDER: accountMapperProvider,
    INTEROP_ACCOUNT_MAPPER_BASE_URI: accountMapperProvider === 'default' ? 'https://am-api-dev.dev-dp.dts-stn.com' : undefined,
    INTEROP_ACCOUNT_MAPPER_USERINFO_PATHNAME: '/api/v1/sp/userinfo',
    INTEROP_DOCUMENT_UPLOAD_PROVIDER: 'default',
    SESSION_EXPIRES_SECONDS: 1200,
    SESSION_KEY_PREFIX: 'SESSION:',
    SESSION_STORAGE_MEMORY_MAX_SIZE: 1000,
    SESSION_STORAGE_TTL_OFFSET_SECONDS: 0,
    SESSION_STORAGE_TYPE: 'memory',
  } as unknown as ServerConfig;

  const container = new Container();
  container.load(createHealthContainerModule(serverConfig), createMappersContainerModule(), createRepositoriesContainerModule(serverConfig), createServicesContainerModule(serverConfig), createWebContainerModule(serverConfig));
  container.bind(TYPES.ServerConfig).toConstantValue(serverConfig);
  container.bind(TYPES.CacheFactory).toConstantValue(createTestCacheFactory());
  container.rebind(TYPES.HttpClient).toConstantValue(mock<HttpClient>());
  return container;
}

describe('services container module auth provider bindings', () => {
  it('binds the RAOIDC service and its config, not OpenID, for AUTH_PROVIDER=raoidc', () => {
    const container = createContainer('raoidc', 'mock');

    expect(container.get(TYPES.AuthClient)).toBeInstanceOf(RaoidcAuthClient);
    expect(container.get(TYPES.AuthClient)).toBe(container.get(TYPES.AuthClient));
    expect(container.get(TYPES.AuthSessionValidator)).toBeInstanceOf(RaoidcSessionValidator);
    expect(container.get(TYPES.RaoidcAuthClientConfig)).toBeInstanceOf(RaoidcAuthClientConfig);
    expect(container.get(TYPES.RaoidcAuthClientConfig)).toBe(container.get(TYPES.RaoidcAuthClientConfig));
    expect(container.isBound(TYPES.IsamsAuthClientConfig)).toBe(false);
    expect(container.isBound(TYPES.AuthSessionIndex)).toBe(false);
    expect(container.isBound(TYPES.AuthSessionRefreshService)).toBe(false);
    expect(container.isBound(TYPES.AccountMapperService)).toBe(false);
    expect(container.isBound(TYPES.AccountMapperRepository)).toBe(false);
    expect(container.isBound(TYPES.AccountMapperRepositoryDefaultConfig)).toBe(false);
    expect(container.getAll(TYPES.HealthCheck).some((check) => check instanceof AccountMapperHealthCheck)).toBe(false);
  });

  it('binds the OpenID service and its config, not RAOIDC, for AUTH_PROVIDER=isams', () => {
    const container = createContainer('isams');

    expect(container.get(TYPES.AuthClient)).toBeInstanceOf(IsamsAuthClient);
    expect(container.get(TYPES.AuthClient)).toBe(container.get(TYPES.AuthClient));
    expect(container.get(TYPES.AuthSessionValidator)).toBeInstanceOf(OidcSessionValidator);
    expect(container.get(TYPES.AuthSessionIndex)).toBeInstanceOf(DefaultAuthSessionIndex);
    expect(container.get(TYPES.AuthSessionRefreshService)).toBeInstanceOf(DefaultAuthSessionRefreshService);
    expect(container.isBound(TYPES.IsamsAuthClientConfig)).toBe(true);
    expect(container.isBound(TYPES.RaoidcAuthClientConfig)).toBe(false);
    expect(container.get(TYPES.AccountMapperService)).toBe(container.get(TYPES.AccountMapperService));
    expect(container.get(TYPES.AccountMapperRepositoryDefaultConfig)).toBeInstanceOf(AccountMapperRepositoryDefaultConfig);
    expect(container.get(TYPES.AccountMapperRepositoryDefaultConfig)).toBe(container.get(TYPES.AccountMapperRepositoryDefaultConfig));
    expect(container.get(TYPES.AccountMapperRepository)).toBeInstanceOf(DefaultAccountMapperRepository);
    expect(container.getAll(TYPES.HealthCheck).some((check) => check instanceof AccountMapperHealthCheck)).toBe(true);
  });

  it('uses the synthetic repository for iSAMS when the AccountMapper mock is enabled', async () => {
    const container = createContainer('isams', 'mock');

    expect(container.isBound(TYPES.AccountMapperRepositoryDefaultConfig)).toBe(false);
    expect(container.get(TYPES.AccountMapperRepository)).toBeInstanceOf(MockAccountMapperRepository);
    await expect(container.get(TYPES.AccountMapperService).getUserInfo({ accessToken: Redacted.make('synthetic-token') })).resolves.toEqual({
      applicationGuid: 'synthetic-account-mapper-guid',
      sin: Redacted.make('900000001'),
      uid: Option.some('synthetic-account-mapper-uid'),
    });
    expect(container.get(TYPES.HttpClient).instrumentedFetch).not.toHaveBeenCalled();
  });
});
