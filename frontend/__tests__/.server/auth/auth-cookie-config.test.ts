// @vitest-environment node

import { Container } from 'inversify';
import { describe, expect, it } from 'vitest';

import { AuthCookieConfig } from '~/.server/auth/auth-cookie-config';
import { TYPES } from '~/.server/constants';
import { createAuthContainerModule } from '~/.server/container-modules/auth-container-module';

describe('AuthCookieConfig', () => {
  it('resolves host-locked __Host- config in secure production and /auth fallback otherwise', () => {
    expect(new AuthCookieConfig({ NODE_ENV: 'production', SESSION_COOKIE_SECURE: true })).toMatchObject({
      secure: true,
      path: '/',
      handshakeCookiePrefix: '__Host-cdcp_auth_tx_',
    });
    expect(new AuthCookieConfig({ NODE_ENV: 'production', SESSION_COOKIE_SECURE: false })).toMatchObject({
      secure: false,
      path: '/auth',
      handshakeCookiePrefix: 'cdcp_auth_tx_',
    });
    expect(new AuthCookieConfig({ NODE_ENV: 'development', SESSION_COOKIE_SECURE: true })).toMatchObject({
      secure: false,
      path: '/auth',
      handshakeCookiePrefix: 'cdcp_auth_tx_',
    });
  });

  it('binds as a singleton in the auth container module', () => {
    const container = new Container();
    container.bind(TYPES.ServerConfig).toConstantValue({
      NODE_ENV: 'production',
      SESSION_COOKIE_SECURE: true,
    } as never);
    container.load(createAuthContainerModule());

    const first = container.get(TYPES.AuthCookieConfig);
    const second = container.get(TYPES.AuthCookieConfig);

    expect(first).toBeInstanceOf(AuthCookieConfig);
    expect(first).toBe(second);
    expect(first.handshakeCookiePrefix).toBe('__Host-cdcp_auth_tx_');
  });
});
