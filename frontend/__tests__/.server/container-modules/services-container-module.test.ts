import { Redacted } from 'effect';
import { Container } from 'inversify';
import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { AuthProvider } from '~/.server/auth/auth-provider-config-schema';
import { DefaultOpenIdService } from '~/.server/auth/openid-service';
import { DefaultRaoidcService } from '~/.server/auth/raoidc-service';
import { RaoidcServiceConfig } from '~/.server/auth/raoidc-service-config';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import { createServicesContainerModule } from '~/.server/container-modules/services-container-module';
import type { HttpClient } from '~/.server/http';

import { createTestCacheFactory } from '../caching/fixtures/test-cache-factory';

function createContainer(authProvider: AuthProvider) {
  const serverConfig = {
    AUTH_PROVIDER: authProvider,
    AUTH_RAOIDC_BASE_URL: 'https://auth.example.test',
    AUTH_RAOIDC_CLIENT_ID: 'client-id',
    AUTH_RAOIDC_METADATA_CACHE_TTL_SECONDS: 600,
    AUTH_JWT_PRIVATE_KEY: Redacted.make('private-key'),
    AUTH_LOGOUT_REDIRECT_URL: 'https://auth.example.test/logout',
    AUTH_OIDC_ISSUER_URL: 'https://isams.example.test/oauth2',
    AUTH_OIDC_DISCOVERY_CACHE_TTL_SECONDS: 0,
    AUTH_OIDC_CLIENT_ID: 'cdcp-isams-client',
    AUTH_OIDC_REDIRECT_URI: 'https://cdcp.example.test/auth/callback/oidc',
    AUTH_OIDC_PRIVATE_KEY_ID: 'cdcp-isams-test-sig',
    AUTH_OIDC_ENCRYPTION_PRIVATE_KEY: Redacted.make('encryption-private-key'),
    AUTH_OIDC_SCOPE: 'openid profile email',
    AUTH_OIDC_CLIENT_ASSERTION_AUDIENCE: 'token-endpoint',
    ENABLED_MOCKS: [],
    SESSION_STORAGE_TYPE: 'memory',
  } as unknown as ServerConfig;

  const container = new Container();
  container.load(createServicesContainerModule(serverConfig));
  container.bind(TYPES.ServerConfig).toConstantValue(serverConfig);
  container.bind(TYPES.CacheFactory).toConstantValue(createTestCacheFactory());
  container.rebind(TYPES.HttpClient).toConstantValue(mock<HttpClient>());
  return container;
}

describe('services container module auth provider bindings', () => {
  it('binds the RAOIDC service and its config, not OpenID, for AUTH_PROVIDER=raoidc', () => {
    const container = createContainer('raoidc');

    expect(container.get(TYPES.AuthService)).toBeInstanceOf(DefaultRaoidcService);
    expect(container.get(TYPES.AuthService)).toBe(container.get(TYPES.AuthService));
    expect(container.get(TYPES.RaoidcServiceConfig)).toBeInstanceOf(RaoidcServiceConfig);
    expect(container.get(TYPES.RaoidcServiceConfig)).toBe(container.get(TYPES.RaoidcServiceConfig));
    expect(container.isBound(TYPES.OpenIdServiceConfig)).toBe(false);
  });

  it('binds the OpenID service and its config, not RAOIDC, for AUTH_PROVIDER=oidc', () => {
    const container = createContainer('oidc');

    expect(container.get(TYPES.AuthService)).toBeInstanceOf(DefaultOpenIdService);
    expect(container.get(TYPES.AuthService)).toBe(container.get(TYPES.AuthService));
    expect(container.isBound(TYPES.OpenIdServiceConfig)).toBe(true);
    expect(container.isBound(TYPES.RaoidcServiceConfig)).toBe(false);
  });
});
