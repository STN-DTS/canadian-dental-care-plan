import { Result } from 'effect';
import * as z from 'zod';

import { isPrivateKey } from '~/.server/utils/crypto-utils';
import { validateOAuthIssuer } from '~/.server/utils/url-utils';
import { stringToRedacted } from '~/.server/utils/zod-utils';

/** The only callback path the auth loader serves for AUTH_PROVIDER=oidc. */
export const OIDC_CALLBACK_PATHNAME = '/auth/callback/oidc';

/** Loopback hosts that may use plain HTTP for local development (RFC 8252 section 7.3); everything else needs HTTPS. */
const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * The redirect URI is sent at authorization and token exchange, so it must point at the served callback path with no
 * query, fragment or credentials. It must also be canonical (for example no explicit default port or uppercase host),
 * because URL parsing would otherwise send a different string than the registered one. It must use HTTPS, except on
 * loopback hosts, so the authorization code and state are not sent without TLS.
 */
function isValidOidcRedirectUri(value: string): boolean {
  if (!URL.canParse(value)) {
    return false;
  }

  const url = new URL(value);
  const isSecure = url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK_HOSTNAMES.has(url.hostname));
  return isSecure && url.href === value && url.pathname === OIDC_CALLBACK_PATHNAME && url.search === '' && url.hash === '' && !value.includes('?') && !value.includes('#') && url.username === '' && url.password === '';
}

/** RS256 requires an RSA key; iSAMS accepts 2048- or 4096-bit keys. */
function isValidRs256PrivateKey(value: string): boolean {
  return isPrivateKey(value, { asymmetricKeyType: 'rsa', minModulusLength: 2048 });
}

/** Settings for the RAOIDC sign-in flow, used by both the real service (`raoidc`) and the local mock (`mock`). */
const raoidcSettingsSchema = {
  AUTH_RAOIDC_BASE_URL: z.string().trim().nonempty(),
  AUTH_RAOIDC_CLIENT_ID: z.string().trim().nonempty(),
};

/** The real RAOIDC (ECAS) service. The default when `AUTH_PROVIDER` is omitted. */
const raoidcAuthProviderConfigSchema = z.object({
  AUTH_PROVIDER: z.literal('raoidc').default('raoidc'),
  ...raoidcSettingsSchema,
});

/**
 * The RAOIDC flow against the simulated provider served at `/oidc/*`. That route is gated by `raoidc` in
 * `ENABLED_MOCKS`, which the server config requires for this provider.
 */
const mockAuthProviderConfigSchema = z.object({
  AUTH_PROVIDER: z.literal('mock'),
  ...raoidcSettingsSchema,
});

/**
 * iSAMS OpenID Connect connectivity proof: authorization code flow with PKCE (S256) and `private_key_jwt` (RS256)
 * client authentication. Only the settings that exchange needs are accepted; endpoints come from the issuer's
 * discovery document. The callback reports verified connectivity and never signs a CDCP user in.
 */
const oidcAuthProviderConfigSchema = z.object({
  AUTH_PROVIDER: z.literal('oidc'),

  /** HTTPS issuer identifier; discovery uses `<issuer>/.well-known/openid-configuration`. */
  AUTH_OIDC_ISSUER_URL: z
    .string()
    .trim()
    .refine((val) => Result.isSuccess(validateOAuthIssuer(val)), { error: 'Invalid OIDC issuer URL' }),
  AUTH_OIDC_CLIENT_ID: z.string().trim().nonempty(),

  /** The exact redirect URI registered with the provider; sent unchanged at authorization and token exchange. */
  AUTH_OIDC_REDIRECT_URI: z
    .string()
    .trim()
    .refine(isValidOidcRedirectUri, { error: `OIDC redirect URI must use HTTPS (or HTTP on a loopback host) and the ${OIDC_CALLBACK_PATHNAME} path, in canonical form, with no query, fragment or credentials` }),

  /** RSA signing key registered for `private_key_jwt` (PEM or single-line base64 PKCS#8). */
  AUTH_OIDC_PRIVATE_KEY: z.string().refine(isValidRs256PrivateKey, { error: 'OIDC private key must be an RSA key of at least 2048 bits' }).pipe(stringToRedacted),

  /** Key identifier (`kid`) of the registered signing key, as configured with the provider. */
  AUTH_OIDC_PRIVATE_KEY_ID: z.string().trim().nonempty(),

  /** Client assertion `aud`: the discovered token endpoint, or the issuer identifier. Confirm against the registration. */
  AUTH_OIDC_CLIENT_ASSERTION_AUDIENCE: z.enum(['token-endpoint', 'issuer']).default('token-endpoint'),
});

/**
 * Selects the interactive user sign-in provider and validates only that provider's settings.
 */
export const authProviderConfigSchema = z.discriminatedUnion('AUTH_PROVIDER', [raoidcAuthProviderConfigSchema, mockAuthProviderConfigSchema, oidcAuthProviderConfigSchema]);

export type AuthProviderConfig = z.infer<typeof authProviderConfigSchema>;

export type AuthProvider = AuthProviderConfig['AUTH_PROVIDER'];

/** Config for the providers that use the RAOIDC sign-in flow (`raoidc` and `mock`). */
export type RaoidcAuthProviderConfig = Extract<AuthProviderConfig, { AUTH_PROVIDER: 'raoidc' | 'mock' }>;

/** Config for the iSAMS OIDC connectivity proof (`oidc`). */
export type OidcAuthProviderConfig = Extract<AuthProviderConfig, { AUTH_PROVIDER: 'oidc' }>;

/**
 * Returns true if the provider uses the RAOIDC sign-in flow, which narrows the config to include the RAOIDC settings.
 */
export function usesRaoidc<T extends AuthProviderConfig>(config: T): config is Extract<T, { AUTH_PROVIDER: 'raoidc' | 'mock' }> {
  return config.AUTH_PROVIDER === 'raoidc' || config.AUTH_PROVIDER === 'mock';
}
