import { redirectDocument } from 'react-router';

import { ATTR_ERROR_TYPE } from '@opentelemetry/semantic-conventions';
import { Option } from 'effect';

import { buildCallbackUri } from '~/.server/auth/auth-provider-config-utils';
import { TYPES } from '~/.server/constants';
import { getAppContext } from '~/.server/context/app-context';
import { createLogger } from '~/.server/logging';
import { isSafeReturnUrl } from '~/.server/utils/url-utils';

import type { Route } from './+types/login';

const defaultReturnUrl = '/';

/**
 * Handler for `/auth/login` (and legacy `/auth/login/raoidc`) requests. Dispatches to the configured provider.
 */
export async function loader({ url }: Route.LoaderArgs) {
  const { appContainer, session } = getAppContext();
  const instrumentationService = appContainer.get(TYPES.InstrumentationService);
  instrumentationService.createCounter('auth.login.requests').add(1);

  const { AUTH_PROVIDER } = appContainer.get(TYPES.ServerConfig);

  const log = createLogger(`auth.login.${AUTH_PROVIDER}`);

  instrumentationService.createCounter(`auth.login.${AUTH_PROVIDER}.requests`).add(1);

  const returnUrl = url.searchParams.get('returnto');

  if (returnUrl && !isSafeReturnUrl(returnUrl)) {
    log.debug('Invalid authentication return URL', { [ATTR_ERROR_TYPE]: 'invalid_authentication_return_url' });
    instrumentationService.createCounter(`auth.login.${AUTH_PROVIDER}.requests.invalid-return-url`).add(1);

    return Response.json(null, { status: 400 });
  }

  const authClient = appContainer.get(TYPES.AuthClient);
  const redirectUri = buildCallbackUri(url.origin, AUTH_PROVIDER);
  const omitMaxAge = AUTH_PROVIDER === 'isams' && Option.getOrElse(session.find('authOmitMaxAge'), () => false);

  if (session.has('authOmitMaxAge')) {
    session.unset('authOmitMaxAge');
  }

  const { authUrl, codeVerifier, maxAge, nonce, state } = omitMaxAge //
    ? await authClient.generateSigninRequest(redirectUri, { omitMaxAge: true })
    : await authClient.generateSigninRequest(redirectUri);

  log.debug('Storing pending sign-in values in session for callback validation');
  session.set('authCodeVerifier', codeVerifier);

  if (maxAge !== undefined) {
    session.set('authMaxAge', maxAge);
  } else if (session.has('authMaxAge')) {
    session.unset('authMaxAge');
  }

  session.set('authNonce', nonce);
  session.set('authReturnUrl', returnUrl ?? defaultReturnUrl);
  session.set('authState', state);

  log.debug('Redirecting to provider sign-in');
  return redirectDocument(authUrl.href);
}
