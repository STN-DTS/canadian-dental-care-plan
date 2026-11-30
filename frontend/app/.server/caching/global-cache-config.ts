import * as z from 'zod';

import { clientEnvSchema } from '~/utils/env-utils';

/**
 * Deployment identity and image version isolate caches without per-pod IDs.
 * These are existing application variables, not a separate cache configuration.
 */
const globalCacheConfigSchema = clientEnvSchema.pick({ BUILD_VERSION: true }).extend({
  OTEL_SERVICE_NAME: z.string().trim().nonempty().default('canadian-dental-care-plan'),
  OTEL_ENVIRONMENT: z.string().trim().nonempty().default('localhost'),
});

/** All replicas of the same deployment and image use the same Redis namespace. */
export function getGlobalCachePrefix(): string {
  const config = globalCacheConfigSchema.parse(process.env);
  return ['GLOBAL_CACHE', config.OTEL_SERVICE_NAME, config.OTEL_ENVIRONMENT, config.BUILD_VERSION].map((segment) => encodeURIComponent(segment).replaceAll('*', '%2A')).join(':');
}
