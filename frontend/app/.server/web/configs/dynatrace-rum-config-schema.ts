import * as z from 'zod';

/**
 * Matches a Dynatrace Classic (Managed) `_complete.js` pathname and captures
 * `(clusterId, environmentId, applicationId)`:
 * - `clusterId`: 1–64 alphanumeric, underscore, or hyphen characters (e.g. `managed`)
 * - `environmentId`: lowercase UUID (`8-4-4-4-12` hex)
 * - `applicationId`: 12–16 lowercase hex characters (matches Dynatrace's internal `/^[\da-f]{12,16}$/`)
 */
export const DYNATRACE_COMPLETE_SCRIPT_PATH_REGEX = /^\/jstag\/([A-Za-z0-9_-]{1,64})\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/([0-9a-f]{12,16})_complete\.js$/;

/**
 * Schema branch active when `DYNATRACE_RUM_ENABLED` is `'false'` or omitted.
 * Requires no additional `DYNATRACE_RUM_*` environment variables.
 */
const dynatraceRumDisabledConfigSchema = z.object({
  /** Disables Dynatrace RUM script injection and the same-origin `/metrics/*` proxy (default). */
  DYNATRACE_RUM_ENABLED: z.literal('false').default('false'),
});

/**
 * Schema branch active when `DYNATRACE_RUM_ENABLED` is `'true'`.
 * Validates the Managed `_complete.js` upstream URL and proxy resilience tunables.
 */
const dynatraceRumEnabledConfigSchema = z.object({
  /** Enables Dynatrace RUM script injection (`<script src="/metrics/lib.js" async>`) and the `/metrics/*` proxy. */
  DYNATRACE_RUM_ENABLED: z.literal('true'),

  /**
   * Internal HTTPS URL of the Dynatrace Classic (Managed) `_complete.js` bundle:
   * `https://<managed-origin>/jstag/<clusterId>/<environmentId>/<applicationId>_complete.js`.
   *
   * The beacon ingestion endpoint (`/bf/<environmentId>`) and target application ID are
   * automatically derived from this validated URL.
   */
  DYNATRACE_RUM_SCRIPT_URI: z.url({ protocol: /^https$/ }).refine(
    (value) => {
      const parsed = new URL(value);
      return parsed.username === '' && parsed.password === '' && parsed.search === '' && parsed.hash === '' && DYNATRACE_COMPLETE_SCRIPT_PATH_REGEX.test(parsed.pathname);
    },
    {
      error: 'Must be an HTTPS URL matching https://<host>/jstag/<clusterId>/<env-uuid>/<12-16-hex-appId>_complete.js with no query string, fragment, or credentials',
    },
  ),

  /** Shared cache freshness TTL (seconds) for the proxied `_complete.js` bundle (default: 3600). */
  DYNATRACE_RUM_AGENT_CACHE_TTL_SECONDS: z.coerce
    .number()
    .int()
    .positive()
    .default(60 * 60),

  /** Maximum allowed raw beacon POST payload size in bytes (default: 262144 [256 KiB], max: 1 MiB). */
  DYNATRACE_RUM_BEACON_MAX_BODY_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .max(1024 * 1024)
    .default(256 * 1024),

  /** Maximum concurrent in-flight beacon forwards per pod, also bounding the dedicated Undici connection pool (default: 8, max: 64). */
  DYNATRACE_RUM_BEACON_MAX_IN_FLIGHT: z.coerce.number().int().positive().max(64).default(8),

  /** Dedicated per-IP beacon rate limit in requests per 60-second window (default: 120, max: 10000). */
  DYNATRACE_RUM_BEACON_RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().positive().max(10_000).default(120),

  /** End-to-end deadline (ms) for reading beacon bodies and forwarding upstream script/beacon requests (default: 2000, max: 30000). */
  DYNATRACE_RUM_PROXY_TIMEOUT_MS: z.coerce.number().int().positive().max(30_000).default(2000),
});

/**
 * Discriminated union schema for Dynatrace Classic (Managed) RUM configuration.
 *
 * When `DYNATRACE_RUM_ENABLED` is `'false'` (or omitted), no RUM variables are required.
 * When `DYNATRACE_RUM_ENABLED` is `'true'`, `DYNATRACE_RUM_SCRIPT_URI` and proxy tunables are validated.
 */
export const dynatraceRumConfigSchema = z.discriminatedUnion('DYNATRACE_RUM_ENABLED', [dynatraceRumDisabledConfigSchema, dynatraceRumEnabledConfigSchema]);

/** Parsed server environment shape produced by {@link dynatraceRumConfigSchema}. */
export type DynatraceRumConfigEnv = z.infer<typeof dynatraceRumConfigSchema>;
