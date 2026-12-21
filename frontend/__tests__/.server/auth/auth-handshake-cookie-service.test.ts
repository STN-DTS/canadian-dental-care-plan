// @vitest-environment node

import { Option } from 'effect';
import { Container } from 'inversify';
import { describe, expect, it } from 'vitest';

import { AuthCookieConfig } from '~/.server/auth/auth-cookie-config';
import { AuthHandshakeConfig } from '~/.server/auth/auth-handshake-config';
import { DEFAULT_AUTH_HANDSHAKE_MAX_COOKIES, DEFAULT_AUTH_HANDSHAKE_TTL_SECONDS } from '~/.server/auth/auth-handshake-config-schema';
import { DefaultAuthHandshakeCookieService } from '~/.server/auth/auth-handshake-cookie-service';
import { isValidAuthState } from '~/.server/auth/auth-handshake-store';
import { TYPES } from '~/.server/constants';
import { createAuthContainerModule } from '~/.server/container-modules/auth-container-module';

const defaultHandshakeConfig = new AuthHandshakeConfig({
  AUTH_HANDSHAKE_TTL_SECONDS: DEFAULT_AUTH_HANDSHAKE_TTL_SECONDS,
  AUTH_HANDSHAKE_MAX_COOKIES: DEFAULT_AUTH_HANDSHAKE_MAX_COOKIES,
});

function createRequestWithCookie(cookieHeader?: string): Request {
  return new Request('https://localhost/auth/login/raoidc', cookieHeader ? { headers: { cookie: cookieHeader } } : undefined);
}

describe('DefaultAuthHandshakeCookieService', () => {
  it('validates state length and allowed characters', () => {
    expect(isValidAuthState('abc123_-XYZ')).toBe(true);
    expect(isValidAuthState('')).toBe(false);
    expect(isValidAuthState(undefined)).toBe(false);
    expect(isValidAuthState('a'.repeat(129))).toBe(false);
    expect(isValidAuthState('bad state!')).toBe(false);
  });

  it('binds as a singleton in the auth container module', () => {
    const container = new Container();
    container.bind(TYPES.ServerConfig).toConstantValue({
      NODE_ENV: 'production',
      SESSION_COOKIE_SECURE: true,
      SESSION_COOKIE_DOMAIN: undefined,
      AUTH_HANDSHAKE_TTL_SECONDS: DEFAULT_AUTH_HANDSHAKE_TTL_SECONDS,
      AUTH_HANDSHAKE_MAX_COOKIES: DEFAULT_AUTH_HANDSHAKE_MAX_COOKIES,
    } as never);
    container.load(createAuthContainerModule());

    const first = container.get(TYPES.AuthHandshakeCookieService);
    const second = container.get(TYPES.AuthHandshakeCookieService);

    expect(first).toBeInstanceOf(DefaultAuthHandshakeCookieService);
    expect(first).toBe(second);
  });

  it('issues, reads, and clears __Host- cookies with Path=/ and no Domain in host-locked mode', async () => {
    const hostConfig = new AuthCookieConfig({ NODE_ENV: 'production', SESSION_COOKIE_SECURE: true });
    const service = new DefaultAuthHandshakeCookieService(hostConfig, defaultHandshakeConfig);

    const [setCookie] = await service.issueCookies({ request: createRequestWithCookie(), state: 'state-1', bindingToken: 'tok-1' });
    expect(setCookie).toMatch(/^__Host-cdcp_auth_tx_[0-9a-f]{16}=/);
    expect(setCookie).toContain(`Max-Age=${DEFAULT_AUTH_HANDSHAKE_TTL_SECONDS}`);
    expect(setCookie).toContain('Path=/');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).not.toContain('Domain=');

    const cookiePair = setCookie!.split(';', 1)[0]!;
    const cookieName = cookiePair.split('=', 1)[0]!;
    expect(await service.clearCookie('state-1')).toBe(`${cookieName}=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax`);

    const header = `other=1; ${cookiePair}`;
    expect(await service.readBindingToken(createRequestWithCookie(header), 'state-1')).toEqual(Option.some('tok-1'));
    expect(await service.readBindingToken(createRequestWithCookie(header), 'state-2')).toEqual(Option.none());
    expect(await service.readBindingToken(createRequestWithCookie(`${cookieName}=not-valid-base64!!!`), 'state-1')).toEqual(Option.none());
    expect(await service.readBindingToken(createRequestWithCookie(), 'state-1')).toEqual(Option.none());
  });

  it('issues and clears non-host cookies with Path=/auth in non-secure environments', async () => {
    const devConfig = new AuthCookieConfig({ NODE_ENV: 'development', SESSION_COOKIE_SECURE: true });
    const customHandshakeConfig = new AuthHandshakeConfig({ AUTH_HANDSHAKE_TTL_SECONDS: 300, AUTH_HANDSHAKE_MAX_COOKIES: 3 });
    const service = new DefaultAuthHandshakeCookieService(devConfig, customHandshakeConfig);

    const [setCookie] = await service.issueCookies({ request: createRequestWithCookie(), state: 'state-1', bindingToken: 'tok-1' });
    expect(setCookie).toMatch(/^cdcp_auth_tx_[0-9a-f]{16}=/);
    expect(setCookie).toContain('Path=/auth');
    expect(setCookie).toContain('Max-Age=300');
    expect(setCookie).not.toContain('Secure');
    expect(setCookie).not.toContain('Domain=');

    const cookieName = setCookie!.split('=', 1)[0]!;
    expect(await service.clearCookie('state-1')).toBe(`${cookieName}=; Max-Age=0; Path=/auth; HttpOnly; SameSite=Lax`);
  });

  it('prunes only exact 16-hex binding cookies and caps clear headers to configured maxCookies', async () => {
    const hostConfig = new AuthCookieConfig({ NODE_ENV: 'production', SESSION_COOKIE_SECURE: true });
    const service = new DefaultAuthHandshakeCookieService(hostConfig, defaultHandshakeConfig);
    const makeTag = (n: number) => n.toString(16).padStart(16, '0');

    const fourCookies = [1, 2, 3, 4].map((n) => `__Host-cdcp_auth_tx_${makeTag(n)}=v`).join('; ');
    const underLimitHeaders = await service.issueCookies({ request: createRequestWithCookie(fourCookies), state: 'state-5', bindingToken: 'tok-5' });
    expect(underLimitHeaders).toHaveLength(1);
    expect(underLimitHeaders[0]).not.toContain('Max-Age=0');

    // Non-16-hex synthetic cookies must be ignored, and clear count must be capped at 5 (+ 1 new cookie = 6 total).
    const manyCookies = ['__Host-cdcp_auth_tx_short=ignored', 'cdcp_auth_tx_0000000000000099=wrong-prefix', ...Array.from({ length: 20 }, (_, index) => `__Host-cdcp_auth_tx_${makeTag(index + 1)}=v`)].join('; ');
    const overLimitHeaders = await service.issueCookies({ request: createRequestWithCookie(manyCookies), state: 'state-new', bindingToken: 'tok-new' });

    expect(overLimitHeaders).toHaveLength(6);
    expect(overLimitHeaders[0]).toBe(`__Host-cdcp_auth_tx_${makeTag(1)}=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax`);
    expect(overLimitHeaders[4]).toBe(`__Host-cdcp_auth_tx_${makeTag(5)}=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax`);
    expect(overLimitHeaders[5]).toContain(`Max-Age=${DEFAULT_AUTH_HANDSHAKE_TTL_SECONDS}`);
  });
});
