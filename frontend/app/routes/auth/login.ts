import { redirectDocument } from 'react-router';

import { ATTR_ERROR_TYPE } from '@opentelemetry/semantic-conventions';
import { Option } from 'effect';

import { TYPES } from '~/.server/constants';
import { getAppContext } from '~/.server/context/app-context';
import { createLogger } from '~/.server/logging';
import { isSafeReturnUrl } from '~/.server/utils/url-utils';

import type { Route } from './+types/login';

const defaultReturnUrl = '/';

function createNoStoreHeaders(): Headers {
  return new Headers({ 'Cache-Control': 'no-store' });
}

/**
 * Handler for `/auth/login` (and legacy `/auth/login/raoidc`) requests. Dispatches to the configured provider.
 */
export async function loader({ request, url }: Route.LoaderArgs) {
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

    return Response.json(null, { status: 400, headers: createNoStoreHeaders() });
  }

  const authClient = appContainer.get(TYPES.AuthClient);
  const redirectUri = new URL(authClient.callbackPathname, url.origin).href;
  const omitMaxAge = Option.getOrElse(session.find('authOmitMaxAge'), () => false);

  if (session.has('authOmitMaxAge')) {
    session.unset('authOmitMaxAge');
    await session.save();
  }

  const { authUrl, codeVerifier, maxAge, nonce, state } = omitMaxAge //
    ? await authClient.generateSigninRequest(redirectUri, { omitMaxAge: true })
    : await authClient.generateSigninRequest(redirectUri);

  log.debug('Storing pending sign-in handshake for callback validation');
  const authHandshakeStore = appContainer.get(TYPES.AuthHandshakeStore);
  const { bindingToken } = await authHandshakeStore.create({
    state,
    codeVerifier,
    ...(maxAge !== undefined && { maxAge }),
    nonce,
    returnUrl: returnUrl ?? defaultReturnUrl,
  });

  const authHandshakeCookieService = appContainer.get(TYPES.AuthHandshakeCookieService);
  const headers = createNoStoreHeaders();

  for (const cookieHeader of await authHandshakeCookieService.issueCookies({ request, state, bindingToken })) {
    headers.append('Set-Cookie', cookieHeader);
  }

  log.debug('Redirecting to provider sign-in');
  return redirectDocument(authUrl.href, { headers });
}
