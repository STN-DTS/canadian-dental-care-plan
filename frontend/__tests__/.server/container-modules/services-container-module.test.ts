import { Redacted } from 'effect';
import { Container } from 'inversify';
import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { AuthProvider } from '~/.server/auth/auth-provider-config-schema';
import { DefaultRaoidcService } from '~/.server/auth/raoidc-service';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import { createServicesContainerModule } from '~/.server/container-modules/services-container-module';
import type { HttpClient } from '~/.server/http';
import { AppError } from '~/errors/app-error';
import { ErrorCodes } from '~/errors/error-codes';

import { createTestCacheFactory } from '../caching/fixtures/test-cache-factory';

function createContainer(authProvider: AuthProvider) {
  const serverConfig = {
    AUTH_PROVIDER: authProvider,
    AUTH_RAOIDC_BASE_URL: 'https://auth.example.test',
    AUTH_RAOIDC_CLIENT_ID: 'client-id',
    AUTH_RAOIDC_METADATA_CACHE_TTL_SECONDS: 600,
    AUTH_JWT_PRIVATE_KEY: Redacted.make('private-key'),
    AUTH_LOGOUT_REDIRECT_URL: 'https://auth.example.test/logout',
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
  it.each<AuthProvider>(['raoidc', 'mock'])('binds the RAOIDC service to the shared auth contract for AUTH_PROVIDER=%s', (authProvider) => {
    expect(createContainer(authProvider).get(TYPES.AuthService)).toBeInstanceOf(DefaultRaoidcService);
  });

  it('fails explicitly instead of falling back to RAOIDC for AUTH_PROVIDER=oidc', () => {
    const container = createContainer('oidc');

    expect(() => container.get(TYPES.AuthService)).toThrow(AppError);
    expect(() => container.get(TYPES.AuthService)).toThrow(expect.objectContaining({ errorCode: ErrorCodes.PLT_CONFIG_AUTH_PROVIDER_NOT_IMPLEMENTED, message: 'AUTH_PROVIDER=oidc is not implemented yet.' }));
  });
});
