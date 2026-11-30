import { DiagLogLevel } from '@opentelemetry/api';
import { randomUUID } from 'node:crypto';
import * as z from 'zod';

import { appIdentityDiscoveryCacheConfigSchema } from '~/.server/auth/app-identity-discovery-cache-config-schema';
import { appIdentityTokenCacheConfigSchema } from '~/.server/auth/app-identity-token-cache-config-schema';
import { authProviderConfigSchema } from '~/.server/auth/auth-provider-config-schema';
import { documentUploadRepositoryConfigSchema } from '~/.server/domain/repositories/configs/document-upload-repository-config-schema';
import { generateCryptoKey } from '~/.server/utils/crypto-utils';
import { singleton } from '~/.server/utils/instance-registry';
import { endpointPathname, stringToRedacted } from '~/.server/utils/zod-utils';
import { isValidDateTimeString } from '~/utils/date-utils';
import type { ClientEnv } from '~/utils/env-utils';
import { clientEnvSchema } from '~/utils/env-utils';

// none, error, warn, info, debug, verbose, all
const otelLogLevels = new Set(Object.keys(DiagLogLevel).map((key) => key.toLowerCase()));

/**
 * returns false if and only if the passed-in function throws
 */
function tryOrElseFalse(fn: () => void) {
  try {
    fn();
    return true;
  } catch {
    return false;
  }
}

const validMockNames = ['cct', 'code-tables', 'evidentiary-document', 'gc-notify', 'power-platform', 'profile', 'raoidc', 'status-check', 'verification-code', 'wsaddress'] as const;
export type MockName = (typeof validMockNames)[number];

// refiners
const areValidMockNames = (arr: Array<string>): arr is Array<MockName> => arr.every((mockName) => validMockNames.includes(mockName as MockName));
const isValidPublicKey = (val: string) =>
  tryOrElseFalse(async () => {
    await generateCryptoKey(val, 'verify');
  });
const isValidPrivateKey = (val: string) =>
  tryOrElseFalse(async () => {
    await generateCryptoKey(val, 'sign');
  });

// transformers
const csvToArray = (csv?: string) => csv?.split(',').map((str) => str.trim()) ?? [];
const emptyToUndefined = (val?: string) => (val === '' ? undefined : val);
const toBoolean = (val?: string) => val === 'true';
const toNumber = (val?: string) => (val ? Number.parseInt(val) : undefined);

/**
 * Environment variables that will be available to server only.
 */
// oxfmt-ignore
const baseServerEnvSchema  = clientEnvSchema.extend({
  NODE_ENV: z.enum(['production', 'development', 'test']),

  // applicant category codes
  APPLICANT_CATEGORY_CODE_INDIVIDUAL: z.string().trim().nonempty().default("775170000"),
  APPLICANT_CATEGORY_CODE_FAMILY: z.string().trim().nonempty().default("775170001"),
  APPLICANT_CATEGORY_CODE_DEPENDENT_ONLY: z.string().trim().nonempty().default("775170002"),

  // benefit application channel codes
  BENEFIT_APPLICATION_CHANNEL_CODE_PUBLIC: z.string().trim().nonempty().default("775170001"),
  BENEFIT_APPLICATION_CHANNEL_CODE_PROTECTED: z.string().trim().nonempty().default("775170004"),

  // evidentiary document type codes
  EVIDENTIARY_DOCUMENT_TYPE_CODE_OTHER: z.string().trim().nonempty().default("998"),

  // province/territory lookup identifiers
  ALBERTA_PROVINCE_ID: z.string().trim().nonempty().default("3b17d494-35b3-eb11-8236-0022486d8d5f"),
  BRITISH_COLUMBIA_PROVINCE_ID: z.string().trim().nonempty().default("9c440baa-35b3-eb11-8236-0022486d8d5f"),
  MANITOBA_PROVINCE_ID: z.string().trim().nonempty().default("6d861c55-36b3-eb11-8236-0022486d8d5f"),
  NEW_BRUNSWICK_PROVINCE_ID: z.string().trim().nonempty().default("23dc27a2-36b3-eb11-8236-0022486d8d5f"),
  NOVA_SCOTIA_PROVINCE_ID: z.string().trim().nonempty().default("fc2243c9-36b3-eb11-8236-0022486d8d5f"),
  ONTARIO_PROVINCE_ID: z.string().trim().nonempty().default("daf4d05b-37b3-eb11-8236-0022486d8d5f"),
  QUEBEC_PROVINCE_ID: z.string().trim().nonempty().default("39449f70-37b3-eb11-8236-0022486d8d5f"),
  SASKATCHEWAN_PROVINCE_ID: z.string().trim().nonempty().default("5bc09caf-38b3-eb11-8236-0022486d8d5f"),
  NEWFOUNDLAND_PROVINCE_ID: z.string().trim().nonempty().default("5abc28c9-38b3-eb11-8236-0022486d8d5f"),
  PRINCE_EDWARD_ISLAND_PROVINCE_ID: z.string().trim().nonempty().default("3b8110df-38b3-eb11-8236-0022486d8d5f"),
  NUNAVUT_PROVINCE_ID: z.string().trim().nonempty().default("9936c08e-39b3-eb11-8236-0022486d8d5f"),
  NORTHWEST_TERRITORIES_PROVINCE_ID: z.string().trim().nonempty().default("6026aca2-39b3-eb11-8236-0022486d8d5f"),
  YUKON_PROVINCE_ID: z.string().trim().nonempty().default("8fef32b7-39b3-eb11-8236-0022486d8d5f"),

  // language codes
  ENGLISH_LANGUAGE_CODE: z.coerce.number().default(1033),
  FRENCH_LANGUAGE_CODE: z.coerce.number().default(1036),

  // interop API base settings
  INTEROP_API_BASE_URI: z.url(),
  INTEROP_API_SUBSCRIPTION_KEY: z.string().trim().nonempty().pipe(stringToRedacted),
  INTEROP_API_MAX_RETRIES: z.coerce.number().default(3),
  INTEROP_API_BACKOFF_MS: z.coerce.number().default(100),

  // interop API settings
  INTEROP_ADDRESS_VALIDATION_BASE_URI: z.string().trim().transform(emptyToUndefined).pipe(z.url().optional()).optional(),
  INTEROP_ADDRESS_VALIDATION_SUBSCRIPTION_KEY: z.string().trim().transform(emptyToUndefined).pipe(stringToRedacted.optional()).optional(),
  INTEROP_ADDRESS_VALIDATION_CORRECT_PATHNAME: endpointPathname('/address/validation/v1/CAN/correct'),
  INTEROP_ADDRESS_VALIDATION_REQUEST_CITY_MAX_LENGTH: z.coerce.number().int().positive().default(30),
  INTEROP_APPEAL_UPLOAD_ELIGIBILITY_BASE_URI: z.string().trim().transform(emptyToUndefined).pipe(z.url().optional()).optional(),
  INTEROP_APPEAL_UPLOAD_ELIGIBILITY_SUBSCRIPTION_KEY: z.string().trim().transform(emptyToUndefined).pipe(stringToRedacted.optional()).optional(),
  INTEROP_APPEAL_UPLOAD_ELIGIBILITY_PATHNAME: endpointPathname("/dental-care/appeal-upload-eligible/pp/v1/esdc_clients(esdc_clientnumber='{clientNumber}')", ['clientNumber']),
  INTEROP_APPLICANT_BASE_URI: z.string().trim().transform(emptyToUndefined).optional(),
  INTEROP_APPLICANT_SUBSCRIPTION_KEY: z.string().trim().transform(emptyToUndefined).pipe(stringToRedacted.optional()).optional(),
  INTEROP_CLIENT_ELIGIBILITY_APPLICANT_PATHNAME: endpointPathname('/dental-care/applicant-information/dts/v1/applicant-eligibility'),
  INTEROP_APPLICANT_PATHNAME: endpointPathname('/dental-care/applicant-information/dts/v1/applicant'),
  INTEROP_BENEFIT_APPLICATION_BASE_URI: z.string().trim().transform(emptyToUndefined).optional(),
  INTEROP_BENEFIT_APPLICATION_SUBSCRIPTION_KEY: z.string().trim().transform(emptyToUndefined).pipe(stringToRedacted.optional()).optional(),
  INTEROP_BENEFIT_APPLICATION_PATHNAME: endpointPathname('/dental-care/applicant-information/dts/v1/benefit-application'),
  INTEROP_BENEFIT_RENEWAL_BASE_URI: z.string().trim().transform(emptyToUndefined).pipe(z.url().optional()).optional(),
  INTEROP_BENEFIT_RENEWAL_SUBSCRIPTION_KEY: z.string().trim().transform(emptyToUndefined).pipe(stringToRedacted.optional()).optional(),
  INTEROP_BENEFIT_RENEWAL_PATHNAME: endpointPathname('/dental-care/applicant-information/dts/v1/benefit-application'),
  INTEROP_CCT_BASE_URI: z.string().trim().transform(emptyToUndefined).optional(),
  INTEROP_CCT_COMMUNITY: z.string().default('CDCP'),
  INTEROP_CCT_SUBSCRIPTION_KEY: z.string().trim().transform(emptyToUndefined).pipe(stringToRedacted.optional()).optional(),
  INTEROP_CCT_GET_DOC_INFO_BY_CLIENT_ID_PATHNAME: endpointPathname('/dental-care/client-letters/cct/v1/GetDocInfoByClientId'),
  INTEROP_CCT_GET_PDF_BY_LETTER_ID_PATHNAME: endpointPathname('/dental-care/client-letters/cct/v1/GetPdfByLetterId'),
  INTEROP_CLIENT_APPLICATION_BASE_URI: z.string().trim().transform(emptyToUndefined).pipe(z.url().optional()).optional(),
  INTEROP_CLIENT_APPLICATION_SUBSCRIPTION_KEY: z.string().trim().transform(emptyToUndefined).pipe(stringToRedacted.optional()).optional(),
  INTEROP_CLIENT_APPLICATION_RETRIEVE_BENEFIT_APPLICATION_PATHNAME: endpointPathname('/dental-care/applicant-information/dts/v1/retrieve-benefit-application'),
  INTEROP_CLIENT_ELIGIBILITY_BASE_URI: z.string().trim().transform(emptyToUndefined).pipe(z.url().optional()).optional(),
  INTEROP_CLIENT_ELIGIBILITY_SUBSCRIPTION_KEY: z.string().trim().transform(emptyToUndefined).pipe(stringToRedacted.optional()).optional(),
  INTEROP_CLIENT_FRIENDLY_STATUS_BASE_URI: z.string().trim().transform(emptyToUndefined).pipe(z.url().optional()).optional(),
  INTEROP_CLIENT_FRIENDLY_STATUS_SUBSCRIPTION_KEY: z.string().trim().transform(emptyToUndefined).pipe(stringToRedacted.optional()).optional(),
  INTEROP_CLIENT_FRIENDLY_STATUS_PATHNAME: endpointPathname('/dental-care/code-list/pp/v1/esdc_clientfriendlystatuses'),
  INTEROP_COUNTRY_PATHNAME: endpointPathname('/dental-care/code-list/pp/v1/esdc_countries'),
  INTEROP_COUNTRY_BASE_URI: z.string().trim().transform(emptyToUndefined).pipe(z.url().optional()).optional(),
  INTEROP_COUNTRY_SUBSCRIPTION_KEY: z.string().trim().transform(emptyToUndefined).pipe(stringToRedacted.optional()).optional(),
  INTEROP_DOCUMENT_UPLOAD_REASON_BASE_URI: z.string().trim().transform(emptyToUndefined).pipe(z.url().optional()).optional(),
  INTEROP_DOCUMENT_UPLOAD_REASON_SUBSCRIPTION_KEY: z.string().trim().transform(emptyToUndefined).pipe(stringToRedacted.optional()).optional(),
  INTEROP_DOCUMENT_UPLOAD_REASON_PATHNAME: endpointPathname('/dental-care/code-list/pp/v1/esdc_documentuploadreasons'),
  INTEROP_EVIDENTIARY_DOCUMENT_BASE_URI: z.string().trim().transform(emptyToUndefined).pipe(z.url().optional()).optional(),
  INTEROP_EVIDENTIARY_DOCUMENT_SUBSCRIPTION_KEY: z.string().trim().transform(emptyToUndefined).pipe(stringToRedacted.optional()).optional(),
  INTEROP_EVIDENTIARY_DOCUMENT_TYPE_BASE_URI: z.string().trim().transform(emptyToUndefined).pipe(z.url().optional()).optional(),
  INTEROP_EVIDENTIARY_DOCUMENT_TYPE_SUBSCRIPTION_KEY: z.string().trim().transform(emptyToUndefined).pipe(stringToRedacted.optional()).optional(),
  INTEROP_EVIDENTIARY_DOCUMENT_TYPE_PATHNAME: endpointPathname('/dental-care/code-list/pp/v1/esdc_evidentiarydocumenttypes'),
  INTEROP_EVIDENTIARY_DOCUMENT_PATHNAME: endpointPathname('/dental-care/doc-metadata/pp/v1/esdc_evidentiarydocuments'),
  INTEROP_EVIDENTIARY_DOCUMENT_UPLOAD_PATHNAME: endpointPathname('/dental-care/doc-metadata/pp/v1/esdc_clients({clientId})/Microsoft.Dynamics.CRM.esdc_UploadEvidentiaryDocuments', ['clientId']),
  INTEROP_GOVERNMENT_INSURANCE_PLAN_BASE_URI: z.string().trim().transform(emptyToUndefined).pipe(z.url().optional()).optional(),
  INTEROP_GOVERNMENT_INSURANCE_PLAN_SUBSCRIPTION_KEY: z.string().trim().transform(emptyToUndefined).pipe(stringToRedacted.optional()).optional(),
  INTEROP_GOVERNMENT_INSURANCE_PLAN_PATHNAME: endpointPathname('/dental-care/code-list/pp/v1/esdc_governmentinsuranceplans'),
  INTEROP_LETTER_TYPE_BASE_URI: z.string().trim().transform(emptyToUndefined).pipe(z.url().optional()).optional(),
  INTEROP_LETTER_TYPE_SUBSCRIPTION_KEY: z.string().trim().transform(emptyToUndefined).pipe(stringToRedacted.optional()).optional(),
  INTEROP_LETTER_TYPE_PATHNAME: endpointPathname('/dental-care/code-list/pp/v1/esdc_cctlettertypes'),
  INTEROP_VERIFICATION_CODE_NOTIFICATIONS_EMAIL_PATHNAME: endpointPathname('/notifications/email-txt-notifications/v1/notifications/email'),
  INTEROP_VERIFICATION_CODE_NOTIFICATIONS_PATHNAME: endpointPathname('/notifications/email-txt-notifications/v1/notifications'),
  INTEROP_PROFILE_BASE_URI: z.string().trim().transform(emptyToUndefined).pipe(z.url().optional()).optional(),
  INTEROP_PROFILE_SUBSCRIPTION_KEY: z.string().trim().transform(emptyToUndefined).pipe(stringToRedacted.optional()).optional(),
  INTEROP_PROFILE_UPDATE_BENEFIT_APPLICATION_PATHNAME: endpointPathname('/dental-care/applicant-information/dts/v1/update-benefit-application'),
  INTEROP_PROVINCE_TERRITORY_STATE_BASE_URI: z.string().trim().transform(emptyToUndefined).pipe(z.url().optional()).optional(),
  INTEROP_PROVINCE_TERRITORY_STATE_SUBSCRIPTION_KEY: z.string().trim().transform(emptyToUndefined).pipe(stringToRedacted.optional()).optional(),
  INTEROP_PROVINCE_TERRITORY_STATE_COUNTRIES_PATHNAME: endpointPathname('/dental-care/code-list/pp/v1/esdc_countries'),
  INTEROP_STATUS_CHECK_BASE_URI: z.string().trim().transform(emptyToUndefined).optional(),
  INTEROP_STATUS_CHECK_SUBSCRIPTION_KEY: z.string().trim().transform(emptyToUndefined).pipe(stringToRedacted.optional()).optional(),
  INTEROP_STATUS_CHECK_STATUS_FNLNDOB_PATHNAME: endpointPathname('/dental-care/status-check/v1/status_fnlndob'),
  INTEROP_STATUS_CHECK_STATUS_PATHNAME: endpointPathname('/dental-care/status-check/v1/status'),
  INTEROP_VERIFICATION_CODE_BASE_URI: z.string().trim().transform(emptyToUndefined).pipe(z.url().optional()).optional(),
  INTEROP_VERIFICATION_CODE_SUBSCRIPTION_KEY: z.string().trim().transform(emptyToUndefined).pipe(stringToRedacted.optional()).optional(),

  // auth/oidc settings
  AUTH_JWT_PRIVATE_KEY: z.string().refine(isValidPrivateKey).pipe(stringToRedacted),
  AUTH_JWT_PUBLIC_KEY: z.string().refine(isValidPublicKey),
  AUTH_LOGOUT_REDIRECT_URL: z.url(),
  // AUTH_PROVIDER and the provider-specific settings are in authProviderConfigSchema
  AUTH_RAOIDC_METADATA_CACHE_TTL_SECONDS: z.coerce.number().default(10 * 60),
  AUTH_RASCL_LOGOUT_URL: z.string().trim().nonempty(),

  // GC Notify settings (@see https://documentation.notification.canada.ca/en/)
  GC_NOTIFY_API_KEY: z.string().trim().nonempty().pipe(stringToRedacted),
  GC_NOTIFY_ENGLISH_TEMPLATE_ID: z.string().trim().nonempty().default('8b77428b-56a5-415c-9b48-ef1f10c128e7'),
  GC_NOTIFY_FRENCH_TEMPLATE_ID: z.string().trim().nonempty().default('2991903c-56f9-4c4e-af2e-db3ecf04b44c'),

  // hCaptcha settings (@see https://docs.hcaptcha.com)
  HCAPTCHA_MAX_SCORE: z.coerce.number().default(0.79),
  HCAPTCHA_SECRET_KEY: z.string().trim().nonempty().default('0x0000000000000000000000000000000000000000').pipe(stringToRedacted),
  HCAPTCHA_VERIFY_URL: z.url().default('https://api.hcaptcha.com/siteverify'),

  // http proxy settings
  HTTP_PROXY_URL: z.string().trim().transform(emptyToUndefined).optional(),
  HTTP_PROXY_TLS_TIMEOUT: z.coerce.number().default(30 * 1000),

  // session configuration
  SESSION_STORAGE_TYPE: z.enum(['memory', 'redis']).default('memory'),
  SESSION_STORAGE_TTL_OFFSET_SECONDS: z.coerce.number().int().nonnegative().default(60),
  SESSION_STORAGE_MEMORY_MAX_SIZE: z.coerce.number().int().positive().default(1000),
  SESSION_STORAGE_CLIENT_APPLICATION_TTL_SECONDS: z.coerce.number().int().positive().default(5 * 60),
  SESSION_EXPIRES_SECONDS: z.coerce.number().default(1200),
  SESSION_COOKIE_NAME: z.string().trim().nonempty().default('__CDCP||session'),
  SESSION_COOKIE_DOMAIN: z.string().trim().nonempty().optional(),
  SESSION_COOKIE_PATH: z.string().trim().nonempty().default('/'),
  SESSION_COOKIE_SAME_SITE: z.enum(['lax', 'strict', 'none']).default('lax'),
  SESSION_COOKIE_SECRET: z.string().trim().min(16).default(randomUUID()).pipe(stringToRedacted),
  SESSION_COOKIE_SECURE: z.string().transform(toBoolean).default(true),
  SESSION_KEY_PREFIX: z.string().trim().nonempty().default('SESSION:'),


  // redis server configuration
  REDIS_SENTINEL_NAME: z.string().trim().transform(emptyToUndefined).optional(),
  REDIS_SENTINEL_HOST: z.string().trim().nonempty().default('localhost'),
  // Sentinels by default run listening for connections to TCP port 26379
  REDIS_SENTINEL_PORT: z.coerce.number().default(26_379),
  REDIS_SENTINEL_USERNAME: z.string().trim().nonempty().optional(),
  REDIS_SENTINEL_PASSWORD: z.string().trim().nonempty().pipe(stringToRedacted).optional(),
  REDIS_STANDALONE_HOST: z.string().trim().nonempty().default('localhost'),
  // Redis by default run listening for connections to TCP port 6379
  REDIS_STANDALONE_PORT: z.coerce.number().default(6379),
  REDIS_USERNAME: z.string().trim().nonempty().optional(),
  REDIS_PASSWORD: z.string().trim().nonempty().pipe(stringToRedacted).optional(),
  REDIS_COMMAND_TIMEOUT_SECONDS: z.string().transform(toNumber).default(5),

  // mocks settings
  ENABLED_MOCKS: z.string().transform(emptyToUndefined).transform(csvToArray).refine(areValidMockNames).default([]),
  MOCK_AUTH_ALLOWED_REDIRECTS: z.string().transform(emptyToUndefined).transform(csvToArray).default(['http://localhost:3000/auth/callback/raoidc']),

  // lookup service cache settings (grouped by service)
  LOOKUP_SVC_APPEAL_UPLOAD_ELIGIBILITY_CACHE_MAX_SIZE: z.coerce.number().int().positive().default(5000),
  LOOKUP_SVC_APPEAL_UPLOAD_ELIGIBILITY_CACHE_TTL_SECONDS: z.coerce.number().default(10 * 60),
  LOOKUP_SVC_APPLICATION_YEAR_CACHE_MAX_SIZE: z.coerce.number().int().positive().default(10),
  LOOKUP_SVC_APPLICATION_YEAR_CACHE_TTL_SECONDS: z.coerce.number().default(10 * 60),
  LOOKUP_SVC_CLIENT_ELIGIBILITY_CACHE_MAX_SIZE: z.coerce.number().int().positive().default(5000),
  LOOKUP_SVC_CLIENT_ELIGIBILITY_CACHE_TTL_SECONDS: z.coerce.number().default(10 * 60),
  LOOKUP_SVC_CLIENT_FRIENDLY_STATUS_CACHE_TTL_SECONDS: z.coerce.number().default(10 * 60),
  LOOKUP_SVC_COUNTRY_CACHE_MAX_SIZE: z.coerce.number().int().positive().default(500),
  LOOKUP_SVC_COUNTRY_CACHE_TTL_SECONDS: z.coerce.number().default(10 * 60),
  LOOKUP_SVC_ALL_COUNTRIES_CACHE_TTL_SECONDS: z.coerce.number().default(10 * 60),
  LOOKUP_SVC_DOCUMENT_UPLOAD_REASON_CACHE_MAX_SIZE: z.coerce.number().int().positive().default(500),
  LOOKUP_SVC_DOCUMENT_UPLOAD_REASON_CACHE_TTL_SECONDS: z.coerce.number().default(10 * 60),
  LOOKUP_SVC_ALL_DOCUMENT_UPLOAD_REASONS_CACHE_TTL_SECONDS: z.coerce.number().default(10 * 60),
  LOOKUP_SVC_EVIDENTIARY_DOCUMENT_TYPE_CACHE_MAX_SIZE: z.coerce.number().int().positive().default(500),
  LOOKUP_SVC_EVIDENTIARY_DOCUMENT_TYPE_CACHE_TTL_SECONDS: z.coerce.number().default(10 * 60),
  LOOKUP_SVC_ALL_EVIDENTIARY_DOCUMENT_TYPES_CACHE_TTL_SECONDS: z.coerce.number().default(10 * 60),
  LOOKUP_SVC_FEDERAL_GOVERNMENT_INSURANCE_PLAN_CACHE_MAX_SIZE: z.coerce.number().int().positive().default(500),
  LOOKUP_SVC_FEDERAL_GOVERNMENT_INSURANCE_PLAN_CACHE_TTL_SECONDS: z.coerce.number().default(10 * 60),
  LOOKUP_SVC_ALL_FEDERAL_GOVERNMENT_INSURANCE_PLANS_CACHE_TTL_SECONDS: z.coerce.number().default(10 * 60),
  LOOKUP_SVC_LETTER_TYPE_CACHE_MAX_SIZE: z.coerce.number().int().positive().default(500),
  LOOKUP_SVC_LETTER_TYPE_CACHE_TTL_SECONDS: z.coerce.number().default(10 * 60),
  LOOKUP_SVC_ALL_LETTER_TYPES_CACHE_TTL_SECONDS: z.coerce.number().default(10 * 60),
  LOOKUP_SVC_PROVINCE_TERRITORY_STATE_CACHE_MAX_SIZE: z.coerce.number().int().positive().default(500),
  LOOKUP_SVC_PROVINCE_TERRITORY_STATE_CACHE_TTL_SECONDS: z.coerce.number().default(10 * 60),
  LOOKUP_SVC_ALL_PROVINCE_TERRITORY_STATES_CACHE_TTL_SECONDS: z.coerce.number().default(10 * 60),
  LOOKUP_SVC_PROVINCIAL_GOVERNMENT_INSURANCE_PLAN_CACHE_MAX_SIZE: z.coerce.number().int().positive().default(500),
  LOOKUP_SVC_PROVINCIAL_GOVERNMENT_INSURANCE_PLAN_CACHE_TTL_SECONDS: z.coerce.number().default(10 * 60),
  LOOKUP_SVC_ALL_PROVINCIAL_GOVERNMENT_INSURANCE_PLANS_CACHE_TTL_SECONDS: z.coerce.number().default(10 * 60),

  // OpenTelemetry/Dynatrace settings
  OTEL_LOG_LEVEL: z.string().refine((val) => otelLogLevels.has(val)).default('info'),
  OTEL_API_KEY: z.string().trim().transform(emptyToUndefined).pipe(stringToRedacted.optional()).optional(),
  OTEL_ENVIRONMENT: z.string().trim().nonempty().default('localhost'),
  OTEL_METRICS_ENDPOINT: z.string().trim().transform(emptyToUndefined).optional(),
  OTEL_METRICS_EXPORT_INTERVAL_MILLIS: z.coerce.number().default(60 * 1000),
  OTEL_METRICS_EXPORT_TIMEOUT_MILLIS: z.coerce.number().default(30 * 1000),
  OTEL_SERVICE_NAME: z.string().trim().nonempty().default('canadian-dental-care-plan'),
  OTEL_SERVICE_VERSION: z.string().trim().nonempty().default('0.0.0'),
  OTEL_TRACES_ENDPOINT: z.string().trim().transform(emptyToUndefined).optional(),
  OTEL_USE_CONSOLE_EXPORTERS: z.string().transform(toBoolean).default(false),

  // Dynatrace OneAgent (RUM) - Manual insertion - Retrieve via REST API - Use the Dynatrace API to insert the RUM JavaScript.
  // @see https://docs.dynatrace.com/docs/platform-modules/digital-experience/web-applications/initial-setup/rum-injection#retrieve-via-rest-api
  DYNATRACE_API_RUM_SCRIPT_TOKEN: z.string().trim().transform(emptyToUndefined).pipe(stringToRedacted.optional()).optional(),
  DYNATRACE_API_RUM_SCRIPT_URI: z.string().trim().transform(emptyToUndefined).optional(),
  DYNATRACE_API_RUM_SCRIPT_URI_CACHE_TTL_SECONDS: z.coerce.number().default(1 * 60 * 60),

  // CDCP Website URLs
  CDCP_WEBSITE_APPLY_URL_EN: z.url().default('https://www.canada.ca/en/services/benefits/dental/dental-care-plan/apply.html'),
  CDCP_WEBSITE_APPLY_URL_FR: z.url().default('https://www.canada.ca/fr/services/prestations/dentaire/regime-soins-dentaires/demande.html'),
  CDCP_WEBSITE_RENEW_URL_EN: z.url().default('https://www.canada.ca/en/services/benefits/dental/dental-care-plan/apply.html'),
  CDCP_WEBSITE_RENEW_URL_FR: z.url().default('https://www.canada.ca/fr/services/prestations/dentaire/regime-soins-dentaires/demande.html'),
  CDCP_WEBSITE_STATUS_URL_EN: z.url().default('https://www.canada.ca/en/services/benefits/dental/dental-care-plan/apply.html#status'),
  CDCP_WEBSITE_STATUS_URL_FR: z.url().default('https://www.canada.ca/fr/services/prestations/dentaire/regime-soins-dentaires/demande.html#etat'),
  CDCP_WEBSITE_URL_EN: z.url().default('https://www.canada.ca/en/services/benefits/dental/dental-care-plan.html'),
  CDCP_WEBSITE_URL_FR: z.url().default('https://www.canada.ca/fr/services/prestations/dentaire/regime-soins-dentaires.html'),

  // health check configuration
  HEALTH_CACHE_TTL: z.coerce.number().default(10 * 1000),
  HEALTH_AUTH_JWKS_URI: z.url().optional(),
  HEALTH_AUTH_ROLE: z.string().default('HealthCheck.ViewDetails'),
  HEALTH_AUTH_TOKEN_AUDIENCE: z.string().default('00000000-0000-0000-0000-000000000000'), // intentional default to enforce an audience check when verifying JWTs
  HEALTH_AUTH_TOKEN_ISSUER: z.string().default('https://auth.example.com/'), // intentional default to enforce an issuer check when verifying JWTs
  HEALTH_PLACEHOLDER_REQUEST_VALUE: z.string().default('CDCP_HEALTH_CHECK'),

  /**
   * Defines the start date for the application renewal period.
   */
  RENEWAL_PERIOD_START_DATE: z.iso.datetime().default('2026-04-15T04:00:00.000Z'),

  /**
   * Defines the end date for the application renewal period.
   */
  RENEWAL_PERIOD_END_DATE: z.iso.datetime().default('2026-06-02T03:59:59.999Z'),

  // CSRF token and cookie configuration
  CSRF_TOKEN_COOKIE_NAME: z.string().trim().nonempty().default('__CDCP||csrf'),
  CSRF_TOKEN_COOKIE_SECRET: z.string().trim().nonempty().pipe(stringToRedacted).optional(),
  CSRF_TOKEN_SECRET: z.string().trim().nonempty().pipe(stringToRedacted).optional(),

  /**
   * Defines the duration (in seconds) the application killswitch remains active once engaged.
   *
   * When the killswitch is active (triggered by heavy system load), users
   * attempting to access application or renewal forms will be shown a
   * notification dialog and prevented from proceeding for this specified time
   * period.
   *
   * TODO ::: GjB ::: this is a temporary fix that should eventually be removed
   */
  APPLICATION_KILLSWITCH_TTL_SECONDS: z.coerce.number().default(5 * 60),
})
  /**
   * Refiner to ensure that RENEWAL_PERIOD_END_DATE is greater than or equal to RENEWAL_PERIOD_START_DATE
   */
  .refine(({ RENEWAL_PERIOD_END_DATE, RENEWAL_PERIOD_START_DATE }) => {
    const start = isValidDateTimeString(RENEWAL_PERIOD_START_DATE);
    const end = isValidDateTimeString(RENEWAL_PERIOD_END_DATE);

    if (!start.valid || !end.valid) {
      return false;
    }

    return Temporal.Instant.compare(start.date, end.date) <= 0;
  }, {
    path: ['RENEWAL_PERIOD_END_DATE'],
    message: 'RENEWAL_PERIOD_END_DATE must be greater than or equal to RENEWAL_PERIOD_START_DATE',
  });

const serverEnvSchema = baseServerEnvSchema
  // Combine the base schema with additional configuration schemas
  .and(documentUploadRepositoryConfigSchema)
  .and(appIdentityTokenCacheConfigSchema)
  .and(appIdentityDiscoveryCacheConfigSchema)
  .and(authProviderConfigSchema)
  /**
   * AUTH_PROVIDER=mock signs in through the simulated provider at /oidc, which is only served when the raoidc mock is enabled.
   */
  .refine(({ AUTH_PROVIDER, ENABLED_MOCKS }) => AUTH_PROVIDER !== 'mock' || ENABLED_MOCKS.includes('raoidc'), {
    path: ['AUTH_PROVIDER'],
    message: "AUTH_PROVIDER=mock requires 'raoidc' in ENABLED_MOCKS",
  });

export type ServerEnv = z.infer<typeof serverEnvSchema>;

/**
 * Retrieves and validates the server-side environment variables.
 *
 * Uses the `serverEnv` schema to validate `process.env` and caches the result
 * using a singleton pattern to avoid re-validation on subsequent calls.
 *
 * @returns The validated server environment configuration.
 * @throws {Error} If the environment variables do not match the schema.
 */
export function getEnv(): ServerEnv {
  return singleton('serverEnv', () => {
    const processed = preprocess(process.env);
    const result = serverEnvSchema.safeParse(processed);

    if (!result.success) {
      throw new Error(`Invalid application configuration: ${result.error}`);
    }

    return result.data;
  });
}

/**
 * Retrieves and validates the client-side environment variables.
 *
 * Uses the `clientEnvSchema` to validate `process.env` and caches the result
 * using a singleton pattern to avoid re-validation on subsequent calls.
 *
 * @returns The validated client environment configuration.
 * @throws {Error} If the environment variables do not match the schema.
 */
export function getClientEnv(): ClientEnv {
  return singleton('clientEnv', () => {
    const processed = preprocess(process.env);
    const result = clientEnvSchema.safeParse(processed);

    if (!result.success) {
      throw new Error(`Invalid application configuration: ${result.error}`);
    }

    return result.data;
  });
}

/**
 * Return true if the given mock is enabled
 */
export function mockEnabled(mock: MockName) {
  const { ENABLED_MOCKS } = getEnv();
  return ENABLED_MOCKS.includes(mock);
}

/**
 * Preprocesses validation input.
 *
 * This function takes a record and returns a new record with empty string
 * values replaced with undefined. This is useful for handling optional
 * environment variables that may not be set.
 *
 * @param data - The record to be preprocessed.
 * @returns A new record with empty string values replaced with undefined.
 */
export function preprocess<K extends string | number | symbol, T>(data: Record<K, T>): Record<K, T | undefined> {
  const processedEntries = Object.entries(data) //
    .map(([key, val]) => [key, val === '' ? undefined : val]);

  return Object.fromEntries(processedEntries);
}
