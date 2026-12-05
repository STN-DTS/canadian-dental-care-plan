import { Result } from 'effect';
import * as z from 'zod';

import { OIDC_CALLBACK_PATHNAME, isValidOidcRedirectUri, isValidOidcRsaPrivateKey, isValidOidcScope, isValidRaoidcPrivateKey, normalizeOidcScope } from '~/.server/auth/auth-provider-config-utils';
import { validateOAuthIssuer } from '~/.server/utils/url-utils';
import { stringToRedacted } from '~/.server/utils/zod-utils';

export { OIDC_CALLBACK_PATHNAME } from '~/.server/auth/auth-provider-config-utils';

/** Default OIDC scopes for iSAMS UserInfo retrieval. */
export const DEFAULT_OIDC_SCOPE = 'openid profile email';

/** The RAOIDC (ECAS) sign-in service. The default when `AUTH_PROVIDER` is omitted. */
const raoidcAuthProviderConfigSchema = z.object({
  // Common AUTH_* settings (validated for RAOIDC)
  AUTH_PROVIDER: z.literal('raoidc').default('raoidc'),
  AUTH_JWT_PRIVATE_KEY: z.string().refine(isValidRaoidcPrivateKey, { error: 'RAOIDC private key must be a base64-encoded PKCS#8 RSA key' }).pipe(stringToRedacted),
  AUTH_LOGOUT_REDIRECT_URL: z.url(),

  // RAOIDC-specific settings
  AUTH_RAOIDC_BASE_URL: z.string().trim().nonempty(),
  AUTH_RAOIDC_CLIENT_ID: z.string().trim().nonempty(),
  AUTH_RAOIDC_METADATA_CACHE_TTL_SECONDS: z.coerce.number().default(10 * 60),
});

/**
 * iSAMS OpenID Connect connectivity & encrypted UserInfo proof: authorization code flow with PKCE (S256),
 * `private_key_jwt` (RS256) client authentication, and UserInfo JWE/CEK decryption using a separate encryption key.
 * Endpoints come from the issuer's discovery document. The callback reports verified connectivity and never signs a
 * CDCP user in.
 */
const oidcAuthProviderConfigSchema = z.object({
  // Common AUTH_* settings (validated for OIDC)
  AUTH_PROVIDER: z.literal('oidc'),

  /** RSA signing key registered for `private_key_jwt` (`-sig`, PEM or single-line base64 PKCS#8). */
  AUTH_JWT_PRIVATE_KEY: z.string().refine(isValidOidcRsaPrivateKey, { error: 'OIDC signing private key must be an RSA key of at least 2048 bits' }).pipe(stringToRedacted),

  // OIDC-specific settings
  /** HTTPS issuer identifier; discovery uses `<issuer>/.well-known/openid-configuration`. */
  AUTH_OIDC_ISSUER_URL: z
    .string()
    .trim()
    .refine((val) => Result.isSuccess(validateOAuthIssuer(val)), { error: 'Invalid OIDC issuer URL' }),
  AUTH_OIDC_DISCOVERY_CACHE_TTL_SECONDS: z.coerce.number().int().nonnegative().max(600).default(0),
  AUTH_OIDC_CLIENT_ID: z.string().trim().nonempty(),

  /** The exact redirect URI registered with the provider; sent unchanged at authorization and token exchange. */
  AUTH_OIDC_REDIRECT_URI: z
    .string()
    .trim()
    .refine(isValidOidcRedirectUri, { error: `OIDC redirect URI must use HTTPS (or HTTP on a loopback host) and the ${OIDC_CALLBACK_PATHNAME} path, in canonical form, with no query, fragment or credentials` }),

  /** Key identifier (`kid`) of the registered signing key (`-sig`), as configured with the provider. */
  AUTH_OIDC_PRIVATE_KEY_ID: z.string().trim().nonempty(),

  /** Separate RSA encryption key registered for `/oauth2/userinfo` JWE decryption (`-enc`, PEM or single-line base64 PKCS#8). */
  AUTH_OIDC_ENCRYPTION_PRIVATE_KEY: z.string().refine(isValidOidcRsaPrivateKey, { error: 'OIDC encryption private key must be an RSA key of at least 2048 bits' }).pipe(stringToRedacted),

  /** Space-delimited scopes to request at authorization (must include `openid`; e.g., `openid profile email verified_claims`). */
  AUTH_OIDC_SCOPE: z
    .string()
    .default(DEFAULT_OIDC_SCOPE)
    .transform((val) => (val.trim() === '' ? DEFAULT_OIDC_SCOPE : normalizeOidcScope(val)))
    .refine(isValidOidcScope, { error: 'OIDC scope must be unique space-delimited RFC 6749 scope tokens including openid' }),

  /** Client assertion `aud`: the discovered token endpoint, or the issuer identifier. Confirm against the registration. */
  AUTH_OIDC_CLIENT_ASSERTION_AUDIENCE: z.enum(['token-endpoint', 'issuer']).default('token-endpoint'),

  /** AccountMapper repository implementation: `default` calls iSAMS; `mock` returns a synthetic identity. */
  INTEROP_ACCOUNT_MAPPER_PROVIDER: z.enum(['default', 'mock']).default('default'),
});

/**
 * Selects the interactive user sign-in provider and validates only that provider's settings.
 */
export const authProviderConfigSchema = z.discriminatedUnion('AUTH_PROVIDER', [raoidcAuthProviderConfigSchema, oidcAuthProviderConfigSchema]);

export type AuthProviderConfig = z.infer<typeof authProviderConfigSchema>;

export type AuthProvider = AuthProviderConfig['AUTH_PROVIDER'];
