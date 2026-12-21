import * as z from 'zod';

export const DEFAULT_AUTH_HANDSHAKE_TTL_SECONDS = 900;
export const DEFAULT_AUTH_HANDSHAKE_MAX_COOKIES = 5;

/**
 * Environment variables that tune OIDC handshake storage and browser-binding cookies.
 * All are optional; defaults apply when unset.
 */
export const authHandshakeConfigSchema = z.object({
  /** Lifetime in seconds for pending OIDC handshake transactions and browser-binding cookies. */
  AUTH_HANDSHAKE_TTL_SECONDS: z.coerce.number().int().positive().max(3600).default(DEFAULT_AUTH_HANDSHAKE_TTL_SECONDS),

  /** Maximum number of per-state browser-binding cookies retained per browser before pruning. */
  AUTH_HANDSHAKE_MAX_COOKIES: z.coerce.number().int().min(1).max(20).default(DEFAULT_AUTH_HANDSHAKE_MAX_COOKIES),
});

export type AuthHandshakeConfigEnv = z.infer<typeof authHandshakeConfigSchema>;
