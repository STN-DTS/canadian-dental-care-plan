// @vitest-environment node

import { Container } from 'inversify';
import { describe, expect, it } from 'vitest';

import { AuthHandshakeConfig } from '~/.server/auth/auth-handshake-config';
import { DEFAULT_AUTH_HANDSHAKE_MAX_COOKIES, DEFAULT_AUTH_HANDSHAKE_TTL_SECONDS, authHandshakeConfigSchema } from '~/.server/auth/auth-handshake-config-schema';
import { TYPES } from '~/.server/constants';
import { createAuthContainerModule } from '~/.server/container-modules/auth-container-module';

describe('AuthHandshakeConfig', () => {
  it('applies default TTL and max cookie bounds when env vars are unset', () => {
    const parsed = authHandshakeConfigSchema.parse({});
    const config = new AuthHandshakeConfig(parsed);

    expect(config.ttlSeconds).toBe(DEFAULT_AUTH_HANDSHAKE_TTL_SECONDS);
    expect(config.maxCookies).toBe(DEFAULT_AUTH_HANDSHAKE_MAX_COOKIES);
  });

  it('coerces and validates custom env overrides', () => {
    const parsed = authHandshakeConfigSchema.parse({
      AUTH_HANDSHAKE_TTL_SECONDS: '300',
      AUTH_HANDSHAKE_MAX_COOKIES: '8',
    });
    const config = new AuthHandshakeConfig(parsed);

    expect(config.ttlSeconds).toBe(300);
    expect(config.maxCookies).toBe(8);
  });

  it.each([
    ['zero TTL', { AUTH_HANDSHAKE_TTL_SECONDS: '0' }],
    ['excessive TTL', { AUTH_HANDSHAKE_TTL_SECONDS: '3601' }],
    ['zero max cookies', { AUTH_HANDSHAKE_MAX_COOKIES: '0' }],
    ['excessive max cookies', { AUTH_HANDSHAKE_MAX_COOKIES: '21' }],
  ])('rejects invalid config (%s)', (_label, raw) => {
    expect(authHandshakeConfigSchema.safeParse(raw).success).toBe(false);
  });

  it('binds as a singleton in the auth container module', () => {
    const container = new Container();
    container.bind(TYPES.ServerConfig).toConstantValue({
      AUTH_HANDSHAKE_TTL_SECONDS: 420,
      AUTH_HANDSHAKE_MAX_COOKIES: 3,
    } as never);
    container.load(createAuthContainerModule());

    const first = container.get(TYPES.AuthHandshakeConfig);
    const second = container.get(TYPES.AuthHandshakeConfig);

    expect(first).toBeInstanceOf(AuthHandshakeConfig);
    expect(first).toBe(second);
    expect(first.ttlSeconds).toBe(420);
    expect(first.maxCookies).toBe(3);
  });
});
