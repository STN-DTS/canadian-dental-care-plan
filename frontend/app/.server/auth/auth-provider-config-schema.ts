import * as z from 'zod';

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

/** iSAMS OpenID Connect. Not implemented yet: selecting it makes sign-in fail with an explicit configuration error. */
const oidcAuthProviderConfigSchema = z.object({
  AUTH_PROVIDER: z.literal('oidc'),
});

/**
 * Selects the interactive user sign-in provider and validates only that provider's settings.
 */
export const authProviderConfigSchema = z.discriminatedUnion('AUTH_PROVIDER', [raoidcAuthProviderConfigSchema, mockAuthProviderConfigSchema, oidcAuthProviderConfigSchema]);

export type AuthProviderConfig = z.infer<typeof authProviderConfigSchema>;

export type AuthProvider = AuthProviderConfig['AUTH_PROVIDER'];

/** Config for the providers that use the RAOIDC sign-in flow (`raoidc` and `mock`). */
export type RaoidcAuthProviderConfig = Extract<AuthProviderConfig, { AUTH_PROVIDER: 'raoidc' | 'mock' }>;

/**
 * Returns true if the provider uses the RAOIDC sign-in flow, which narrows the config to include the RAOIDC settings.
 */
export function usesRaoidc<T extends AuthProviderConfig>(config: T): config is Extract<T, { AUTH_PROVIDER: 'raoidc' | 'mock' }> {
  return config.AUTH_PROVIDER === 'raoidc' || config.AUTH_PROVIDER === 'mock';
}
