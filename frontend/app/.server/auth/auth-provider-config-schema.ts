import { Result } from 'effect';
import * as z from 'zod';

import { ISAMS_CALLBACK_PATHNAME, isValidIsamsRedirectUri, isValidIsamsRsaPrivateKey, isValidIsamsScope, isValidRaoidcPrivateKey, normalizeIsamsScope } from '~/.server/auth/auth-provider-config-utils';
import { validateOAuthIssuer } from '~/.server/utils/url-utils';
import { endpointPathname, stringToRedacted } from '~/.server/utils/zod-utils';

export { ISAMS_CALLBACK_PATHNAME } from '~/.server/auth/auth-provider-config-utils';

/** Default OIDC scopes for iSAMS UserInfo retrieval. */
export const DEFAULT_ISAMS_SCOPE = 'openid profile email';

/** Default pathname for the AccountMapper Service Provider userinfo endpoint. */
export const DEFAULT_ACCOUNT_MAPPER_USERINFO_PATHNAME = '/api/v1/sp/userinfo';

function isHttpsBaseUri(value: string): boolean {
  if (!URL.canParse(value) || value.includes('?') || value.includes('#')) {
    return false;
  }

  const url = new URL(value);
  return url.protocol === 'https:' && url.username === '' && url.password === '' && url.search === '' && url.hash === '';
}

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
const isamsAuthProviderConfigSchema = z.object({
  // Common AUTH_* settings (validated for iSAMS)
  AUTH_PROVIDER: z.literal('isams'),

  /** RSA signing key registered for `private_key_jwt` (`-sig`, PEM or single-line base64 PKCS#8). */
  AUTH_JWT_PRIVATE_KEY: z.string().refine(isValidIsamsRsaPrivateKey, { error: 'iSAMS signing private key must be an RSA key of at least 2048 bits' }).pipe(stringToRedacted),

  // iSAMS-specific settings
  /** HTTPS issuer identifier; discovery uses `<issuer>/.well-known/openid-configuration`. */
  AUTH_ISAMS_ISSUER_URL: z
    .string()
    .trim()
    .refine((val) => Result.isSuccess(validateOAuthIssuer(val)), { error: 'Invalid iSAMS issuer URL' }),
  AUTH_ISAMS_DISCOVERY_CACHE_TTL_SECONDS: z.coerce.number().int().nonnegative().max(600).default(0),
  AUTH_ISAMS_CLIENT_ID: z.string().trim().nonempty(),

  /** The exact redirect URI registered with iSAMS; sent unchanged at authorization and token exchange. */
  AUTH_ISAMS_REDIRECT_URI: z
    .string()
    .trim()
    .refine(isValidIsamsRedirectUri, { error: `iSAMS redirect URI must use HTTPS (or HTTP on a loopback host) and the ${ISAMS_CALLBACK_PATHNAME} path, in canonical form, with no query, fragment or credentials` }),

  /** Key identifier (`kid`) of the registered signing key (`-sig`), as configured with iSAMS. */
  AUTH_ISAMS_PRIVATE_KEY_ID: z.string().trim().nonempty(),

  /** Separate RSA encryption key registered for `/oauth2/userinfo` JWE decryption (`-enc`, PEM or single-line base64 PKCS#8). */
  AUTH_ISAMS_ENCRYPTION_PRIVATE_KEY: z.string().refine(isValidIsamsRsaPrivateKey, { error: 'iSAMS encryption private key must be an RSA key of at least 2048 bits' }).pipe(stringToRedacted),

  /** Space-delimited scopes to request at authorization (must include `openid`; e.g., `openid profile email verified_claims`). */
  AUTH_ISAMS_SCOPE: z
    .string()
    .default(DEFAULT_ISAMS_SCOPE)
    .transform((val) => (val.trim() === '' ? DEFAULT_ISAMS_SCOPE : normalizeIsamsScope(val)))
    .refine(isValidIsamsScope, { error: 'iSAMS scope must be unique space-delimited RFC 6749 scope tokens including openid' }),

  /** Client assertion `aud`: the discovered token endpoint, or the issuer identifier. Confirm against the registration. */
  AUTH_ISAMS_CLIENT_ASSERTION_AUDIENCE: z.enum(['token-endpoint', 'issuer']).default('token-endpoint'),

  /** AccountMapper repository implementation: `default` calls AccountMapper; `mock` returns a synthetic identity. */
  INTEROP_ACCOUNT_MAPPER_PROVIDER: z.enum(['default', 'mock']).default('default'),

  /** HTTPS base URI for the AccountMapper API (required when `INTEROP_ACCOUNT_MAPPER_PROVIDER=default`). */
  INTEROP_ACCOUNT_MAPPER_BASE_URI: z.string().trim().refine(isHttpsBaseUri, { error: 'AccountMapper base URI must be an HTTPS URL without credentials, query, or fragment' }).optional(),

  /** Pathname appended to `INTEROP_ACCOUNT_MAPPER_BASE_URI` for Service Provider userinfo lookup. */
  INTEROP_ACCOUNT_MAPPER_USERINFO_PATHNAME: endpointPathname(DEFAULT_ACCOUNT_MAPPER_USERINFO_PATHNAME),

  /** Optional APIM subscription key (`Ocp-Apim-Subscription-Key`) for AccountMapper requests. */
  INTEROP_ACCOUNT_MAPPER_SUBSCRIPTION_KEY: z.preprocess(
    (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
    z
      .string()
      .trim()
      .regex(/^[\x20-\x7E]+$/, { error: 'AccountMapper subscription key must contain only printable ASCII header characters' })
      .pipe(stringToRedacted)
      .optional(),
  ),
});

/**
 * Selects the interactive user sign-in provider and validates only that provider's settings.
 */
export const authProviderConfigSchema = z.discriminatedUnion('AUTH_PROVIDER', [raoidcAuthProviderConfigSchema, isamsAuthProviderConfigSchema]).superRefine((config, ctx) => {
  if (config.AUTH_PROVIDER === 'isams' && config.INTEROP_ACCOUNT_MAPPER_PROVIDER === 'default' && !config.INTEROP_ACCOUNT_MAPPER_BASE_URI) {
    ctx.addIssue({
      code: 'custom',
      path: ['INTEROP_ACCOUNT_MAPPER_BASE_URI'],
      message: 'INTEROP_ACCOUNT_MAPPER_BASE_URI is required when INTEROP_ACCOUNT_MAPPER_PROVIDER=default',
    });
  }
});

export type AuthProviderConfig = z.infer<typeof authProviderConfigSchema>;

export type AuthProvider = AuthProviderConfig['AUTH_PROVIDER'];
