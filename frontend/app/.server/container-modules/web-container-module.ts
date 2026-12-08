import { ContainerModule } from 'inversify';

import type { AuthProvider } from '~/.server/auth/auth-provider-config-schema';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import { DefaultHCaptchaValidator, IsamsSessionValidator, RaoidcSessionValidator } from '~/.server/web/validators';

function authProviderIs(serverConfig: Pick<ServerConfig, 'AUTH_PROVIDER'>, provider: AuthProvider) {
  return () => serverConfig.AUTH_PROVIDER === provider;
}

/**
 * Defines the container module for web bindings.
 */
export function createWebContainerModule(serverConfig: Pick<ServerConfig, 'AUTH_PROVIDER'>): ContainerModule {
  return new ContainerModule((options) => {
    options.bind(TYPES.HCaptchaValidator).to(DefaultHCaptchaValidator);
    options.bind(TYPES.AuthSessionValidator).to(RaoidcSessionValidator).when(authProviderIs(serverConfig, 'raoidc'));
    options.bind(TYPES.AuthSessionValidator).to(IsamsSessionValidator).when(authProviderIs(serverConfig, 'isams'));
  });
}
