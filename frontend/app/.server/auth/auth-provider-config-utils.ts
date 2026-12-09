import { createPublicKey } from 'node:crypto';

import { isPrivateKey, parsePrivateKey } from '~/.server/utils/crypto-utils';

/** The provider-agnostic callback path the auth loader serves for AUTH_PROVIDER=isams. */
export const ISAMS_CALLBACK_PATHNAME = '/auth/callback';

/** The legacy callback path registered for AUTH_PROVIDER=raoidc. */
export const RAOIDC_CALLBACK_PATHNAME = '/auth/callback/raoidc';

/** Builds the callback URI for the active ingress origin and authentication provider. */
export function buildCallbackUri(origin: string, provider: 'raoidc' | 'isams'): string {
  const pathname = provider === 'isams' ? ISAMS_CALLBACK_PATHNAME : RAOIDC_CALLBACK_PATHNAME;
  return new URL(pathname, origin).href;
}

/** RFC 6749 section 3.3 scope-token: printable ASCII excluding space, quote, and backslash. */
const OAUTH_SCOPE_TOKEN = /^[!#-[\]-~]+$/;

/** Opaque identifier characters admitted across HTTP headers and audit logs for iSAMS `sso_correlation_id`. */
const ADMISSIBLE_SSO_CORRELATION_ID = /^[a-zA-Z0-9._:-]{1,255}$/;

/** Rejects standalone or delimited 9-digit SIN-shaped sequences without false-positiving on UUID segments (8-4-4-4-12). */
const SIN_SHAPED_IDENTIFIER = /(?:^|[^a-zA-Z0-9])\d{3}[-.]?\d{3}[-.]?\d{3}(?:[^a-zA-Z0-9]|$)/;

/** Rejects compact JWS (3-part) and JWE (5-part, including direct-encryption empty-CEK) tokens starting with a base64url JSON header (`eyJ`). */
const JWT_SHAPED_TOKEN = /^eyJ[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]*){2}(?:(?:\.[A-Za-z0-9_-]*){2})?$/;

/**
 * Validates an iSAMS `sso_correlation_id` consistently across extraction, AccountMapper forwarding, and audit logs.
 */
export function isValidSsoCorrelationId(value: unknown): value is string {
  return typeof value === 'string' && ADMISSIBLE_SSO_CORRELATION_ID.test(value) && !SIN_SHAPED_IDENTIFIER.test(value) && !JWT_SHAPED_TOKEN.test(value);
}

/** Loopback hosts that may use plain HTTP for local development (RFC 8252 section 7.3); everything else needs HTTPS. */
const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * The redirect URI is sent at authorization and token exchange, so it must point at the served callback path with no
 * query, fragment or credentials. It must also be canonical (for example no explicit default port or uppercase host),
 * because URL parsing would otherwise send a different string than the registered one. It must use HTTPS, except on
 * loopback hosts, so the authorization code and state are not sent without TLS.
 */
export function isValidIsamsRedirectUri(value: string): boolean {
  if (!URL.canParse(value)) {
    return false;
  }

  const url = new URL(value);
  const isSecure = url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK_HOSTNAMES.has(url.hostname));
  return isSecure && url.href === value && url.pathname === ISAMS_CALLBACK_PATHNAME && url.search === '' && url.hash === '' && !value.includes('?') && !value.includes('#') && url.username === '' && url.password === '';
}

/** RAOIDC imports the key via `atob()` as RSA PKCS#8 DER (base64 without PEM headers). */
export function isValidRaoidcPrivateKey(value: string): boolean {
  try {
    atob(value);
  } catch {
    return false;
  }

  return isPrivateKey(value, { asymmetricKeyType: 'rsa' });
}

/** iSAMS accepts 2048- or 4096-bit RSA keys for signing (`private_key_jwt`) and UserInfo JWE encryption. */
export function isValidIsamsRsaPrivateKey(value: string): boolean {
  return isPrivateKey(value, { asymmetricKeyType: 'rsa', minModulusLength: 2048 });
}

/** Returns true when two valid private keys derive the same public key (regardless of PEM vs. base64 DER encoding). */
export function areSamePrivateKey(first: string, second: string): boolean {
  try {
    const firstSpki = createPublicKey(parsePrivateKey(first)).export({ type: 'spki', format: 'der' });
    const secondSpki = createPublicKey(parsePrivateKey(second)).export({ type: 'spki', format: 'der' });
    return firstSpki.equals(secondSpki);
  } catch {
    return false;
  }
}

/** Normalizes space-delimited OAuth scopes. */
export function normalizeIsamsScope(value: string): string {
  return value.trim().split(/\s+/).filter(Boolean).join(' ');
}

/** Validates unique space-delimited RFC 6749 scope tokens including the required `openid` scope. */
export function isValidIsamsScope(value: string): boolean {
  const scopes = value.split(' ').filter(Boolean);
  return scopes.length > 0 && scopes.includes('openid') && scopes.every((scope) => OAUTH_SCOPE_TOKEN.test(scope)) && new Set(scopes).size === scopes.length;
}
