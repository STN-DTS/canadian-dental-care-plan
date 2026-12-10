// @vitest-environment node

import { RouterContextProvider } from 'react-router';

import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { AppContainerProvider } from '~/.server/app-container-provider';
import type { AuthClient, PublicJwks } from '~/.server/auth/auth-client';
import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import type { Session } from '~/.server/web/session';
import { loader } from '~/routes/api/jwks';

describe('/.well-known/jwks.json loader', () => {
  it('returns public JWKS from AuthClient with public caching headers', async () => {
    const jwks: PublicJwks = {
      keys: [
        { kty: 'RSA', n: 'sig-n', e: 'AQAB', kid: 'cdcp-ocp-nonprod-sig', use: 'sig', alg: 'RS256' },
        { kty: 'RSA', n: 'enc-n', e: 'AQAB', kid: 'enc-thumbprint', use: 'enc', alg: 'RSA-OAEP-256' },
      ],
    };
    const authClient = mock<AuthClient>();
    authClient.getJwks.mockResolvedValue(jwks);

    const appContainer = mock<AppContainerProvider>();
    appContainer.get.calledWith(TYPES.AuthClient).mockReturnValue(authClient);

    const context = new RouterContextProvider();
    context.set(appContext, { appContainer, session: mock<Session>() });
    const url = new URL('https://cdcp.example.test/.well-known/jwks.json');

    const response = await loader({ context, params: {}, request: new Request(url), url, pattern: '/.well-known/jwks.json' });

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('application/json');
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=3600');
    expect(await response.json()).toEqual(jwks);
    expect(authClient.getJwks).toHaveBeenCalledOnce();
  });
});
