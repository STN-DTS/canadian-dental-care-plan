import { CacheBusMessageType } from 'bentocache/types';
import type { BentoCachePlugin, Logger as BentoLogger } from 'bentocache/types';

type BentoCacheScope = 'local' | 'memory-only' | 'two-layer';

const diagnosticStores = new Set([
  'CLIENT_ELIGIBILITY_SERVICE_BY_CLIENT_NUMBERS',
  'CLIENT_FRIENDLY_STATUS_SERVICE_ALL',
  'COUNTRY_SERVICE_ALL',
  'COUNTRY_SERVICE_BY_ID',
  'DOCUMENT_UPLOAD_REASON_SERVICE_ALL',
  'DOCUMENT_UPLOAD_REASON_SERVICE_BY_ID',
  'DYNATRACE_RUM_SCRIPT',
  'EVIDENTIARY_DOCUMENT_TYPE_SERVICE_ALL',
  'EVIDENTIARY_DOCUMENT_TYPE_SERVICE_BY_ID',
  'FEDERAL_GOVERNMENT_INSURANCE_PLAN_SERVICE_ALL',
  'FEDERAL_GOVERNMENT_INSURANCE_PLAN_SERVICE_FIND_BY_ID',
  'FEDERAL_GOVERNMENT_INSURANCE_PLAN_SERVICE_GET_BY_ID',
  'HEALTH_ADDRESS_VALIDATION',
  'HEALTH_APPLICANT',
  'HEALTH_APPLICATION_STATUS',
  'HEALTH_CLIENT_FRIENDLY_STATUS',
  'HEALTH_COUNTRY',
  'HEALTH_GOVERNMENT_INSURANCE_PLAN',
  'HEALTH_HCAPTCHA',
  'HEALTH_LETTER',
  'HEALTH_LETTER_TYPE',
  'HEALTH_NOTIFICATION',
  'HEALTH_PROVINCE_TERRITORY_STATE',
  'HEALTH_REDIS',
  'LETTER_TYPE_SERVICE_ALL',
  'LETTER_TYPE_SERVICE_BY_ID',
  'LOCAL_CACHE',
  'PROVINCE_TERRITORY_STATE_SERVICE_ALL',
  'PROVINCE_TERRITORY_STATE_SERVICE_BY_CODE',
  'PROVINCE_TERRITORY_STATE_SERVICE_BY_ID',
  'PROVINCIAL_GOVERNMENT_INSURANCE_PLAN_SERVICE_ALL',
  'PROVINCIAL_GOVERNMENT_INSURANCE_PLAN_SERVICE_FIND_BY_ID',
  'PROVINCIAL_GOVERNMENT_INSURANCE_PLAN_SERVICE_GET_BY_ID',
  'RAOIDC_SERVER_METADATA',
]);

const developmentKeys = new Set(['ALL', 'ALL_STATUSES', 'HEALTHY']);

function formatStore(store: string): string {
  return diagnosticStores.has(store) ? store : '[unlisted]';
}

function describeBusAction(type: string): string {
  switch (type) {
    case CacheBusMessageType.Set:
      return 'entry-write';
    case CacheBusMessageType.Delete:
      return 'entry-delete';
    case CacheBusMessageType.Expire:
      return 'entry-expire';
    case CacheBusMessageType.Clear:
      return 'cache-clear';
    default:
      return 'unknown';
  }
}

function formatKey(key: string): string {
  return process.env.NODE_ENV === 'development' && developmentKeys.has(key) ? key : '[redacted]';
}

/**
 * Logs cache outcomes and peer notification actions at trace or debug level.
 *
 * The scope describes the configured cache, not the layer that served a hit
 * or proof that a remote write succeeded. Only reviewed store names and known
 * bus actions are reported. In development, only approved static keys are
 * shown; other keys, values, and arbitrary payloads are never logged. Unknown
 * store names are replaced with a fixed placeholder.
 *
 * @param logger - The privacy-preserving BentoCache logger.
 * @param scope - Whether the cache is local, named memory-only, or two-layer.
 * @returns A plugin that registers the event listeners.
 */
export function createBentoEventLogger(logger: BentoLogger, scope: BentoCacheScope): BentoCachePlugin {
  const prefix = `BentoCache ${scope}`;

  return {
    register(cache) {
      cache.on('cache:hit', ({ store, key, graced }) => {
        const context = `store=${formatStore(store)}, key=${formatKey(key)}`;

        if (graced) {
          logger.debug(`${prefix}: served stale entry during grace period (${context}, graced=true)`);
        } else {
          logger.trace(`${prefix}: lookup hit (${context}, graced=false)`);
        }
      });
      cache.on('cache:miss', ({ store, key }) => logger.trace(`${prefix}: lookup miss (store=${formatStore(store)}, key=${formatKey(key)})`));
      cache.on('cache:written', ({ store, key }) => logger.debug(`${prefix}: entry write completed (store=${formatStore(store)}, key=${formatKey(key)})`));
      cache.on('cache:deleted', ({ store, key }) => logger.debug(`${prefix}: entry deletion completed (store=${formatStore(store)}, key=${formatKey(key)})`));
      cache.on('cache:expire', ({ store, key }) => logger.debug(`${prefix}: entry logically expired (store=${formatStore(store)}, key=${formatKey(key)})`));
      cache.on('cache:cleared', ({ store }) => logger.debug(`${prefix}: cache clear completed (store=${formatStore(store)})`));
      cache.on('bus:message:published', ({ message }) => logger.trace(`${prefix}: published ${describeBusAction(message.type)} notification`));
      cache.on('bus:message:received', ({ message }) => logger.trace(`${prefix}: received ${describeBusAction(message.type)} notification`));
    },
  };
}
