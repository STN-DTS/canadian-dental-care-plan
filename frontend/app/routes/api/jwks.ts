import { TYPES } from '~/.server/constants';
import { getAppContext } from '~/.server/context/app-context';

import type { Route } from './+types/jwks';

const JWKS_CACHE_CONTROL = 'public, max-age=3600';

/**
 * A JSON endpoint that publishes the application's public keys (`/.well-known/jwks.json`)
 * from the active `AuthClient`.
 */
export async function loader({ context }: Route.LoaderArgs) {
  const { appContainer } = getAppContext(context);
  const authClient = appContainer.get(TYPES.AuthClient);
  const jwks = await authClient.getJwks();

  return Response.json(jwks, {
    headers: {
      'Cache-Control': JWKS_CACHE_CONTROL,
      'Content-Type': 'application/json',
    },
  });
}
