import { inject, injectable } from 'inversify';

import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants/types-constant';
import { DYNATRACE_COMPLETE_SCRIPT_PATH_REGEX } from '~/.server/web/configs/dynatrace-rum-config-schema';
import type { DynatraceRumConfigEnv } from '~/.server/web/configs/dynatrace-rum-config-schema';

/** Narrow slice of {@link ServerConfig} required to instantiate {@link DynatraceRumConfig}. */
export type DynatraceRumConfig_ServerConfig = Pick<ServerConfig, 'HTTP_PROXY_URL'> & DynatraceRumConfigEnv;

/** Discriminated settings branch when Dynatrace RUM is disabled. */
export type DynatraceRumDisabledSettings = Readonly<{
  enabled: false;
}>;

/**
 * Discriminated settings branch when Dynatrace RUM is enabled.
 * All upstream URLs and identifiers are pre-validated and ready for server-side proxy calls.
 */
export type DynatraceRumEnabledSettings = Readonly<{
  enabled: true;
  /** Internal HTTPS origin of the Dynatrace Managed host (e.g. `https://dynatrace.prod-dp.admin.dts-stn.com`). */
  managedOrigin: string;
  /** Dynatrace Managed environment UUID derived from {@link completeScriptUrl}. */
  environmentId: string;
  /** Lowercase 12–16 hex Dynatrace Web Application ID used to validate inbound beacon `app` query parameters. */
  applicationId: string;
  /** Cluster path segment under `/jstag/` (e.g. `managed`). */
  clusterId: string;
  /** Internal HTTPS URL for the unauthenticated `_complete.js` monitoring bundle. */
  completeScriptUrl: URL;
  /** Internal HTTPS URL for the Dynatrace Managed beacon forwarder (`/bf/<environmentId>`). */
  beaconUrl: URL;
  /** Optional corporate HTTP proxy URL used for outbound upstream requests. */
  httpProxyUrl?: string;
  /** Shared cache freshness TTL (seconds) for the rewritten `_complete.js` bundle. */
  agentCacheTtlSeconds: number;
  /** Maximum raw request body size (bytes) accepted on `POST /metrics/collect`. */
  beaconMaxBodyBytes: number;
  /** Maximum concurrent in-flight beacon forwards per pod and dedicated Undici pool size. */
  beaconMaxInFlight: number;
  /** Dedicated per-IP rate limit (requests per minute) for `/metrics/collect`. */
  beaconRateLimitMaxRequests: number;
  /** End-to-end deadline (ms) for reading beacon bodies and calling upstream Dynatrace endpoints. */
  proxyTimeoutMs: number;
}>;

/** Discriminated union of disabled and enabled Dynatrace RUM configurations. */
export type DynatraceRumSettings = DynatraceRumDisabledSettings | DynatraceRumEnabledSettings;

/**
 * Validated Dynatrace Classic (Managed) RUM configuration registered as a singleton in Inversify DI.
 *
 * Exposes a discriminated union (`settings.enabled`) so callers narrow cleanly between
 * disabled and fully resolved `_complete.js` + `/bf/` proxy configurations without ad-hoc env checks.
 */
@injectable()
export class DynatraceRumConfig {
  /** Discriminated configuration state (`settings.enabled` narrows the full enabled fields). */
  readonly settings: DynatraceRumSettings;

  /**
   * Constructs the validated RUM configuration from the parsed server environment.
   *
   * @param serverConfig - Validated server environment containing `DYNATRACE_RUM_*` and `HTTP_PROXY_URL`.
   * @throws {Error} If an enabled config somehow bypasses schema validation with a malformed `_complete.js` pathname.
   */
  constructor(@inject(TYPES.ServerConfig) serverConfig: DynatraceRumConfig_ServerConfig) {
    if (serverConfig.DYNATRACE_RUM_ENABLED !== 'true') {
      this.settings = { enabled: false };
      return;
    }

    const completeScriptUrl = new URL(serverConfig.DYNATRACE_RUM_SCRIPT_URI);
    const pathMatch = DYNATRACE_COMPLETE_SCRIPT_PATH_REGEX.exec(completeScriptUrl.pathname);

    if (!pathMatch) {
      throw new Error('Invalid DYNATRACE_RUM_SCRIPT_URI path format');
    }

    const [, clusterId, environmentId, applicationId] = pathMatch;
    const managedOrigin = completeScriptUrl.origin;

    this.settings = {
      enabled: true,
      managedOrigin,
      environmentId: environmentId!,
      applicationId: applicationId!,
      clusterId: clusterId!,
      completeScriptUrl,
      beaconUrl: new URL(`/bf/${encodeURIComponent(environmentId!)}`, managedOrigin),
      httpProxyUrl: serverConfig.HTTP_PROXY_URL,
      agentCacheTtlSeconds: serverConfig.DYNATRACE_RUM_AGENT_CACHE_TTL_SECONDS,
      beaconMaxBodyBytes: serverConfig.DYNATRACE_RUM_BEACON_MAX_BODY_BYTES,
      beaconMaxInFlight: serverConfig.DYNATRACE_RUM_BEACON_MAX_IN_FLIGHT,
      beaconRateLimitMaxRequests: serverConfig.DYNATRACE_RUM_BEACON_RATE_LIMIT_MAX_REQUESTS,
      proxyTimeoutMs: serverConfig.DYNATRACE_RUM_PROXY_TIMEOUT_MS,
    };
  }

  /** Convenience flag indicating whether Dynatrace RUM injection and proxying are active. */
  get enabled(): boolean {
    return this.settings.enabled;
  }
}
