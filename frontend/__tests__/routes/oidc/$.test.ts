// @vitest-environment node
import { RouterContextProvider } from 'react-router';

import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { AppContainerProvider } from '~/.server/app-container-provider';
import type { AuthProvider } from '~/.server/auth/auth-provider-config-schema';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import type { MockName } from '~/.server/utils/env-utils';
import type { Session } from '~/.server/web/session';
import { loader } from '~/routes/oidc/$';

const mockBaseUrl = 'http://localhost:3000/oidc';

function createArgs(authProvider: AuthProvider, enabledMocks: MockName[]): Parameters<typeof loader>[0] {
  const serverConfig = { AUTH_PROVIDER: authProvider, AUTH_RAOIDC_BASE_URL: mockBaseUrl, ENABLED_MOCKS: enabledMocks } as unknown as ServerConfig;
  const appContainer = mock<AppContainerProvider>();
  appContainer.get.mockImplementation(((serviceIdentifier: unknown) => (serviceIdentifier === TYPES.ServerConfig ? serverConfig : undefined)) as AppContainerProvider['get']);

  const context = new RouterContextProvider();
  context.set(appContext, { appContainer, session: mock<Session>() });
  const url = new URL(`${mockBaseUrl}/.well-known/openid-configuration`);
  return { context, params: { '*': '.well-known/openid-configuration' }, request: new Request(url), url, pattern: '/oidc/*' };
}

async function responseOf(promise: Promise<unknown>): Promise<Response> {
  try {
    return (await promise) as Response;
  } catch (error) {
    if (error instanceof Response) {
      return error;
    }

    throw error;
  }
}

describe('mock RAOIDC route gating', () => {
  it.each<AuthProvider>(['raoidc', 'mock'])('serves the mock discovery document for AUTH_PROVIDER=%s when the raoidc mock is enabled', async (authProvider) => {
    const response = await responseOf(loader(createArgs(authProvider, ['raoidc'])));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ authorization_endpoint: `${mockBaseUrl}/authorize`, token_endpoint: `${mockBaseUrl}/token` });
  });

  it('returns 404 when the raoidc mock is not enabled', async () => {
    const response = await responseOf(loader(createArgs('raoidc', ['verification-code'])));

    expect(response.status).toBe(404);
  });

  it('returns 404 for AUTH_PROVIDER=oidc even when the raoidc mock is enabled', async () => {
    const response = await responseOf(loader(createArgs('oidc', ['raoidc'])));

    expect(response.status).toBe(404);
  });
});
