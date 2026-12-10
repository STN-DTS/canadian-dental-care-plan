import { Redacted, Result } from 'effect';
import * as z from 'zod';

import { areSamePrivateKey, isValidIsamsRsaPrivateKey, isValidIsamsScope, isValidRaoidcPrivateKey, normalizeIsamsScope } from '~/.server/auth/auth-provider-config-utils';
import { validateOAuthIssuer } from '~/.server/utils/url-utils';
import { endpointPathname, stringToRedacted } from '~/.server/utils/zod-utils';

export { ISAMS_CALLBACK_PATHNAME } from '~/.server/auth/auth-provider-config-utils';

/** Default OIDC scopes for iSAMS UserInfo and AccountMapper retrieval. */
export const DEFAULT_ISAMS_SCOPE = 'openid profile email account-mapper:read';

/** Default `max_age` in seconds for iSAMS `/oauth2/authorize` authentication freshness (WP-02-M4b Section 9.3.1: 1200s in production). */
export const DEFAULT_ISAMS_MAX_AGE_SECONDS = 1200;

/** Default HTTP timeout in seconds for iSAMS discovery, token, UserInfo, and JWKS requests. */
export const DEFAULT_ISAMS_REQUEST_TIMEOUT_SECONDS = 10;

/** Default JWT clock skew tolerance in seconds for iSAMS ID token and nested UserInfo JWT verification (WP-02-M4b Section 10.0.1). */
export const DEFAULT_ISAMS_CLOCK_TOLERANCE_SECONDS = 30;

/** Default absolute server-side session ceiling in seconds for iSAMS sessions (WP-02-M4b Section 9.2: 12 hours, further capped by initial ID token `exp`). */
export const DEFAULT_ISAMS_SESSION_MAX_LIFETIME_SECONDS = 43_200;

/** Default English post-logout redirect URI (override with the environment's iSAMS intermediary SLO URI when provided). */
export const DEFAULT_ISAMS_POST_LOGOUT_REDIRECT_URI_EN = 'https://www.canada.ca/en/employment-social-development/services/my-account/logout.html';

/** Default French post-logout redirect URI (override with the environment's iSAMS intermediary SLO URI when provided). */
export const DEFAULT_ISAMS_POST_LOGOUT_REDIRECT_URI_FR = 'https://www.canada.ca/fr/emploi-developpement-social/services/mon-dossier/deconnexion.html';

/** Default pathname for the AccountMapper Service Provider userinfo endpoint. */
export const DEFAULT_ACCOUNT_MAPPER_USERINFO_PATHNAME = '/api/v1/sp/userinfo';

function isHttpsBaseUri(value: string): boolean {
  if (!URL.canParse(value) || value.includes('?') || value.includes('#')) {
    return false;
  }

  const url = new URL(value);
  return url.protocol === 'https:' && url.username === '' && url.password === '' && url.search === '' && url.hash === '';
}

function isHttpsPostLogoutRedirectUri(value: string): boolean {
  if (!/^[\x21-\x7E]+$/.test(value) || value.includes('#') || !URL.canParse(value)) {
    return false;
  }

  const url = new URL(value);
  return url.protocol === 'https:' && url.username === '' && url.password === '' && url.hash === '';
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
 * iSAMS OpenID Connect sign-in: authorization code flow with PKCE (S256),
 * `private_key_jwt` (RS256) client authentication, and UserInfo JWE/CEK decryption using a separate encryption key.
 * Endpoints come from the issuer's discovery document.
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

  /** Optional key identifier (`kid`) of the registered signing key (`-sig`); defaults to its RFC 7638 SHA-256 JWK thumbprint when omitted. */
  AUTH_ISAMS_SIGNING_KEY_ID: z.string().trim().nonempty().optional(),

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

  /** Authentication freshness (`max_age`) in seconds sent on `/oauth2/authorize`; must be a positive integer (never 0). */
  AUTH_ISAMS_MAX_AGE_SECONDS: z.coerce.number().int().positive().default(DEFAULT_ISAMS_MAX_AGE_SECONDS),

  /** HTTP request timeout in seconds for iSAMS discovery, token, UserInfo, and JWKS calls (1-60). */
  AUTH_ISAMS_REQUEST_TIMEOUT_SECONDS: z.coerce.number().int().positive().max(60).default(DEFAULT_ISAMS_REQUEST_TIMEOUT_SECONDS),

  /** JWT clock skew tolerance in seconds for ID token and nested UserInfo JWT verification (0-120; WP-02-M4b recommends 15-30). */
  AUTH_ISAMS_CLOCK_TOLERANCE_SECONDS: z.coerce.number().int().nonnegative().max(120).default(DEFAULT_ISAMS_CLOCK_TOLERANCE_SECONDS),

  /** Maximum absolute lifetime in seconds for an iSAMS server-side session before forced re-authentication (60-86400, default 43200 = 12h). */
  AUTH_ISAMS_SESSION_MAX_LIFETIME_SECONDS: z.coerce.number().int().min(60).max(86_400).default(DEFAULT_ISAMS_SESSION_MAX_LIFETIME_SECONDS),

  /** Post-logout redirect URI (`post_logout_redirect_uri`) for English RP-initiated logout; override with the platform-supplied intermediary SLO URI when needed. */
  AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_EN: z.string().trim().refine(isHttpsPostLogoutRedirectUri, { error: 'iSAMS English post-logout redirect URI must be an HTTPS URL without credentials or fragment' }).default(DEFAULT_ISAMS_POST_LOGOUT_REDIRECT_URI_EN),

  /** Post-logout redirect URI (`post_logout_redirect_uri`) for French RP-initiated logout; override with the platform-supplied intermediary SLO URI when needed. */
  AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_FR: z.string().trim().refine(isHttpsPostLogoutRedirectUri, { error: 'iSAMS French post-logout redirect URI must be an HTTPS URL without credentials or fragment' }).default(DEFAULT_ISAMS_POST_LOGOUT_REDIRECT_URI_FR),

  /** AccountMapper repository implementation: `default` calls AccountMapper; `mock` returns a synthetic identity. */
  INTEROP_ACCOUNT_MAPPER_PROVIDER: z.enum(['default', 'mock']).default('default'),

  /** HTTPS base URI for the AccountMapper API (required when `INTEROP_ACCOUNT_MAPPER_PROVIDER=default`). */
  INTEROP_ACCOUNT_MAPPER_BASE_URI: z.string().trim().refine(isHttpsBaseUri, { error: 'AccountMapper base URI must be an HTTPS URL without credentials, query, or fragment' }).optional(),

  /** Pathname appended to `INTEROP_ACCOUNT_MAPPER_BASE_URI` for Service Provider userinfo lookup. */
  INTEROP_ACCOUNT_MAPPER_USERINFO_PATHNAME: endpointPathname(DEFAULT_ACCOUNT_MAPPER_USERINFO_PATHNAME),

  /** Optional APIM subscription key (`Ocp-Apim-Subscription-Key`) for AccountMapper requests. */
  INTEROP_ACCOUNT_MAPPER_SUBSCRIPTION_KEY: z
    .string()
    .trim()
    .regex(/^[\x20-\x7E]+$/, { error: 'AccountMapper subscription key must contain only printable ASCII header characters' })
    .pipe(stringToRedacted)
    .optional(),
});

/**
 * Selects the interactive user sign-in provider and validates only that provider's settings.
 */
export const authProviderConfigSchema = z.discriminatedUnion('AUTH_PROVIDER', [raoidcAuthProviderConfigSchema, isamsAuthProviderConfigSchema]).superRefine((config, ctx) => {
  if (config.AUTH_PROVIDER !== 'isams') {
    return;
  }

  if (Redacted.isRedacted(config.AUTH_JWT_PRIVATE_KEY) && Redacted.isRedacted(config.AUTH_ISAMS_ENCRYPTION_PRIVATE_KEY) && areSamePrivateKey(Redacted.value(config.AUTH_JWT_PRIVATE_KEY), Redacted.value(config.AUTH_ISAMS_ENCRYPTION_PRIVATE_KEY))) {
    ctx.addIssue({
      code: 'custom',
      path: ['AUTH_ISAMS_ENCRYPTION_PRIVATE_KEY'],
      message: 'AUTH_ISAMS_ENCRYPTION_PRIVATE_KEY must be distinct from AUTH_JWT_PRIVATE_KEY',
    });
  }

  if (config.AUTH_ISAMS_SESSION_MAX_LIFETIME_SECONDS < config.AUTH_ISAMS_MAX_AGE_SECONDS) {
    ctx.addIssue({
      code: 'custom',
      path: ['AUTH_ISAMS_SESSION_MAX_LIFETIME_SECONDS'],
      message: 'AUTH_ISAMS_SESSION_MAX_LIFETIME_SECONDS must be greater than or equal to AUTH_ISAMS_MAX_AGE_SECONDS',
    });
  }

  if (config.INTEROP_ACCOUNT_MAPPER_PROVIDER === 'default') {
    if (!config.INTEROP_ACCOUNT_MAPPER_BASE_URI) {
      ctx.addIssue({
        code: 'custom',
        path: ['INTEROP_ACCOUNT_MAPPER_BASE_URI'],
        message: 'INTEROP_ACCOUNT_MAPPER_BASE_URI is required when INTEROP_ACCOUNT_MAPPER_PROVIDER=default',
      });
    }

    if (!config.AUTH_ISAMS_SCOPE.split(' ').includes('account-mapper:read')) {
      ctx.addIssue({
        code: 'custom',
        path: ['AUTH_ISAMS_SCOPE'],
        message: 'AUTH_ISAMS_SCOPE must include account-mapper:read when INTEROP_ACCOUNT_MAPPER_PROVIDER=default',
      });
    }
  }
});

export type AuthProviderConfig = z.infer<typeof authProviderConfigSchema>;

export type AuthProvider = AuthProviderConfig['AUTH_PROVIDER'];
