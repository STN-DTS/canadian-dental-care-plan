import { Redacted } from 'effect';
import { Container } from 'inversify';
import { createPrivateKey, generateKeyPairSync } from 'node:crypto';
import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest';

import { TYPES } from '~/.server/constants';
import { createConfigsContainerModule } from '~/.server/container-modules/configs-container-module';
import { getClientEnv, getEnv } from '~/.server/utils/env-utils';
import { deleteSingleton, hasSingleton } from '~/.server/utils/instance-registry';

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'der' },
  publicKeyEncoding: { type: 'spki', format: 'der' },
});

const { privateKey: encryptionPrivateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

describe('getEnv secret values', () => {
  beforeEach(() => {
    deleteSingleton('serverEnv');
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('INTEROP_API_BASE_URI', 'https://interop.example.test');
    vi.stubEnv('INTEROP_API_SUBSCRIPTION_KEY', '  subscription-key  ');
    vi.stubEnv('AUTH_JWT_PRIVATE_KEY', privateKey.toString('base64'));
    vi.stubEnv('AUTH_JWT_PUBLIC_KEY', publicKey.toString('base64'));
    vi.stubEnv('AUTH_LOGOUT_REDIRECT_URL', 'https://auth.example.test/logout');
    vi.stubEnv('AUTH_RAOIDC_BASE_URL', 'https://auth.example.test');
    vi.stubEnv('AUTH_RAOIDC_CLIENT_ID', 'client-id');
    vi.stubEnv('AUTH_RASCL_LOGOUT_URL', 'https://auth.example.test/signout');
    vi.stubEnv('GC_NOTIFY_API_KEY', 'notify-key');
    vi.stubEnv('INTEROP_APPLICANT_SUBSCRIPTION_KEY', '  applicant-key  ');
    vi.stubEnv('INTEROP_CCT_SUBSCRIPTION_KEY', '  ');
    vi.stubEnv('INTEROP_DOCUMENT_UPLOAD_PROVIDER', 'mock');
    vi.stubEnv('ENABLED_MOCKS', '');
    vi.stubEnv('INTEROP_DOCUMENT_UPLOAD_OAUTH_ISSUER', '');
    vi.stubEnv('INTEROP_DOCUMENT_UPLOAD_OAUTH_CLIENT_ID', '');
    vi.stubEnv('INTEROP_DOCUMENT_UPLOAD_OAUTH_CLIENT_SECRET', '');
    vi.stubEnv('INTEROP_DOCUMENT_UPLOAD_OAUTH_SCOPE', '');
  });

  afterEach(() => {
    deleteSingleton('serverEnv');
    vi.unstubAllEnvs();
  });

  it('keeps parsed secrets wrapped after validation, including defaults and optional keys', () => {
    const config = getEnv();

    expect(Redacted.isRedacted(config.INTEROP_API_SUBSCRIPTION_KEY)).toBe(true);
    expect(Redacted.value(config.INTEROP_API_SUBSCRIPTION_KEY)).toBe('subscription-key');
    assert(config.INTEROP_APPLICANT_SUBSCRIPTION_KEY);
    expect(Redacted.value(config.INTEROP_APPLICANT_SUBSCRIPTION_KEY)).toBe('applicant-key');
    expect(config.INTEROP_CCT_SUBSCRIPTION_KEY).toBeUndefined();
    expect(Redacted.isRedacted(config.SESSION_COOKIE_SECRET)).toBe(true);
    expect(Redacted.isRedacted(config.HCAPTCHA_SECRET_KEY)).toBe(true);
    expect(Redacted.isRedacted(config.AUTH_JWT_PRIVATE_KEY)).toBe(true);
    expect(Redacted.isRedacted(config.GC_NOTIFY_API_KEY)).toBe(true);
  });

  it('rejects misordered session timeout prompt settings', () => {
    vi.stubEnv('SESSION_TIMEOUT_SECONDS', '300');
    vi.stubEnv('SESSION_TIMEOUT_PROMPT_SECONDS', '300');
    expect(() => getEnv()).toThrow('SESSION_TIMEOUT_PROMPT_SECONDS must be less than SESSION_TIMEOUT_SECONDS');
  });

  it('uses the default app identity token cache settings when none are configured', () => {
    expect(getEnv()).toMatchObject({
      APP_IDENTITY_TOKEN_CACHE_CAPACITY: 100,
      APP_IDENTITY_TOKEN_CACHE_FAILURE_TTL_MS: 5000,
      APP_IDENTITY_TOKEN_CACHE_REFRESH_MARGIN_RATIO: 0.1,
      APP_IDENTITY_TOKEN_CACHE_MAX_REFRESH_MARGIN_MS: 300_000,
      APP_IDENTITY_DISCOVERY_CACHE_CAPACITY: 100,
      APP_IDENTITY_DISCOVERY_CACHE_TTL_MS: 3_600_000,
    });
  });

  it('uses bounded defaults for lookup cache sizes', () => {
    const cacheSizes = {
      LOOKUP_SVC_APPLICATION_YEAR_CACHE_MAX_SIZE: 10,
      LOOKUP_SVC_COUNTRY_CACHE_MAX_SIZE: 500,
      LOOKUP_SVC_DOCUMENT_UPLOAD_REASON_CACHE_MAX_SIZE: 500,
      LOOKUP_SVC_EVIDENTIARY_DOCUMENT_TYPE_CACHE_MAX_SIZE: 500,
      LOOKUP_SVC_FEDERAL_GOVERNMENT_INSURANCE_PLAN_CACHE_MAX_SIZE: 500,
      LOOKUP_SVC_LETTER_TYPE_CACHE_MAX_SIZE: 500,
      LOOKUP_SVC_PROVINCE_TERRITORY_STATE_CACHE_MAX_SIZE: 500,
      LOOKUP_SVC_PROVINCIAL_GOVERNMENT_INSURANCE_PLAN_CACHE_MAX_SIZE: 500,
    } as const;

    for (const name of Object.keys(cacheSizes)) {
      vi.stubEnv(name, undefined);
    }

    expect(getEnv()).toMatchObject(cacheSizes);
  });

  it('reads the app identity token cache settings from the environment', () => {
    vi.stubEnv('APP_IDENTITY_TOKEN_CACHE_CAPACITY', '10');
    vi.stubEnv('APP_IDENTITY_TOKEN_CACHE_FAILURE_TTL_MS', '0');
    vi.stubEnv('APP_IDENTITY_TOKEN_CACHE_REFRESH_MARGIN_RATIO', '0.25');
    vi.stubEnv('APP_IDENTITY_TOKEN_CACHE_MAX_REFRESH_MARGIN_MS', '30000');
    vi.stubEnv('APP_IDENTITY_DISCOVERY_CACHE_CAPACITY', '20');
    vi.stubEnv('APP_IDENTITY_DISCOVERY_CACHE_TTL_MS', '600000');

    expect(getEnv()).toMatchObject({
      APP_IDENTITY_TOKEN_CACHE_CAPACITY: 10,
      APP_IDENTITY_TOKEN_CACHE_FAILURE_TTL_MS: 0,
      APP_IDENTITY_TOKEN_CACHE_REFRESH_MARGIN_RATIO: 0.25,
      APP_IDENTITY_TOKEN_CACHE_MAX_REFRESH_MARGIN_MS: 30_000,
      APP_IDENTITY_DISCOVERY_CACHE_CAPACITY: 20,
      APP_IDENTITY_DISCOVERY_CACHE_TTL_MS: 600_000,
    });
  });

  it.each([
    ['APP_IDENTITY_TOKEN_CACHE_CAPACITY', '0'],
    ['APP_IDENTITY_TOKEN_CACHE_CAPACITY', '1.5'],
    ['APP_IDENTITY_TOKEN_CACHE_FAILURE_TTL_MS', '-1'],
    ['APP_IDENTITY_TOKEN_CACHE_REFRESH_MARGIN_RATIO', '0'],
    ['APP_IDENTITY_TOKEN_CACHE_REFRESH_MARGIN_RATIO', '1'],
    ['APP_IDENTITY_TOKEN_CACHE_REFRESH_MARGIN_RATIO', 'abc'],
    ['APP_IDENTITY_TOKEN_CACHE_MAX_REFRESH_MARGIN_MS', '-5'],
    ['APP_IDENTITY_DISCOVERY_CACHE_CAPACITY', '0'],
    ['APP_IDENTITY_DISCOVERY_CACHE_TTL_MS', '0'],
  ])('rejects %s=%s', (name, value) => {
    vi.stubEnv(name, value);

    expect(() => getEnv()).toThrow('Invalid application configuration');
  });

  it('defaults REDIS_COMMAND_TIMEOUT_SECONDS to 5 when unset', () => {
    vi.stubEnv('REDIS_COMMAND_TIMEOUT_SECONDS', undefined);

    expect(getEnv().REDIS_COMMAND_TIMEOUT_SECONDS).toBe(5);
  });

  it('defaults the Other evidentiary document type code to 998', () => {
    vi.stubEnv('EVIDENTIARY_DOCUMENT_TYPE_CODE_OTHER', undefined);

    expect(getEnv().EVIDENTIARY_DOCUMENT_TYPE_CODE_OTHER).toBe('998');
  });

  it('keeps the Other evidentiary document type code as a trimmed string with leading zeros', () => {
    vi.stubEnv('EVIDENTIARY_DOCUMENT_TYPE_CODE_OTHER', ' 0998 ');

    expect(getEnv().EVIDENTIARY_DOCUMENT_TYPE_CODE_OTHER).toBe('0998');
  });

  it('rejects a blank Other evidentiary document type code', () => {
    vi.stubEnv('EVIDENTIARY_DOCUMENT_TYPE_CODE_OTHER', '  ');

    expect(() => getEnv()).toThrow('Invalid application configuration');
  });

  it('uses the mock document upload provider independently of other service mocks', () => {
    vi.stubEnv('ENABLED_MOCKS', 'cct,code-tables');

    const config = getEnv();
    expect(config.INTEROP_DOCUMENT_UPLOAD_PROVIDER).toBe('mock');
    expect(config.ENABLED_MOCKS).toEqual(['cct', 'code-tables']);
  });

  it('rejects document-upload in ENABLED_MOCKS', () => {
    vi.stubEnv('ENABLED_MOCKS', 'cct,document-upload');

    expect(() => getEnv()).toThrow('ENABLED_MOCKS');
  });

  it('uses the default document upload provider independently of other service mocks', () => {
    configureDefault();
    vi.stubEnv('ENABLED_MOCKS', 'cct');

    const config = getEnv();
    expect(config.INTEROP_DOCUMENT_UPLOAD_PROVIDER).toBe('default');
    expect(config.ENABLED_MOCKS).toEqual(['cct']);
  });

  it('defaults to the real provider when no provider is configured', () => {
    configureDefault();
    vi.stubEnv('INTEROP_DOCUMENT_UPLOAD_PROVIDER', '');

    expect(getEnv().INTEROP_DOCUMENT_UPLOAD_PROVIDER).toBe('default');
  });

  it('rejects a missing EWDU password for the default provider', () => {
    configureDefault();
    vi.stubEnv('EWDU_ENCAPSULATION_PASSWORD', '');

    expect(() => getEnv()).toThrow('Invalid application configuration');
  });

  it('rejects a whitespace-only OAuth secret for the default provider', () => {
    configureDefault();
    vi.stubEnv('INTEROP_DOCUMENT_UPLOAD_OAUTH_CLIENT_SECRET', '   ');

    expect(() => getEnv()).toThrow('Invalid application configuration');
  });

  it.each(['INTEROP_DOCUMENT_UPLOAD_OAUTH_ISSUER', 'INTEROP_DOCUMENT_UPLOAD_OAUTH_CLIENT_ID', 'INTEROP_DOCUMENT_UPLOAD_OAUTH_CLIENT_SECRET', 'INTEROP_DOCUMENT_UPLOAD_OAUTH_SCOPE'] as const)(
    'rejects missing %s for the default provider at startup',
    (key) => {
      configureDefault();
      vi.stubEnv(key, '');
      expect(() => getEnv()).toThrow('Invalid application configuration');
    },
  );

  it.each(['https://identity.example.test', 'https://identity.example.test/organization'])('accepts issuer %s and keeps the OAuth secret redacted without changing its value', (issuer) => {
    configureDefault();
    vi.stubEnv('INTEROP_DOCUMENT_UPLOAD_OAUTH_ISSUER', ` ${issuer} `);
    vi.stubEnv('INTEROP_DOCUMENT_UPLOAD_OAUTH_CLIENT_ID', ' client-id ');
    vi.stubEnv('INTEROP_DOCUMENT_UPLOAD_OAUTH_CLIENT_SECRET', ' secret +&= ');
    vi.stubEnv('INTEROP_DOCUMENT_UPLOAD_OAUTH_SCOPE', ' documents.write ');

    const config = getEnv();
    assert(config.INTEROP_DOCUMENT_UPLOAD_PROVIDER === 'default');
    expect(config.INTEROP_DOCUMENT_UPLOAD_OAUTH_ISSUER).toBe(issuer);
    expect(Redacted.value(config.INTEROP_DOCUMENT_UPLOAD_OAUTH_CLIENT_ID)).toBe('client-id');
    expect(config.INTEROP_DOCUMENT_UPLOAD_OAUTH_SCOPE).toBe('documents.write');
    assert(config.INTEROP_DOCUMENT_UPLOAD_OAUTH_CLIENT_SECRET);
    expect(Redacted.isRedacted(config.INTEROP_DOCUMENT_UPLOAD_OAUTH_CLIENT_SECRET)).toBe(true);
    expect(Redacted.value(config.INTEROP_DOCUMENT_UPLOAD_OAUTH_CLIENT_SECRET)).toBe(' secret +&= ');
    expect(JSON.stringify(config)).not.toContain('secret +&=');
  });

  it.each([
    '../identity',
    'identity.example.test',
    'http://identity.example.test',
    'https://user:password@identity.example.test',
    'https://identity.example.test?query=value',
    'https://identity.example.test#fragment',
    'https://identity.example.test?',
    'https://identity.example.test#',
    'https://identity.example.test/.well-known/openid-configuration',
  ])('rejects unsafe or non-issuer URL %s', (issuer) => {
    configureDefault();
    vi.stubEnv('INTEROP_DOCUMENT_UPLOAD_OAUTH_ISSUER', issuer);
    expect(() => getEnv()).toThrow('Invalid application configuration');
  });

  it('discriminates Dynatrace RUM configuration by DYNATRACE_RUM_ENABLED and binds DynatraceRumConfig in DI', () => {
    vi.stubEnv('DYNATRACE_RUM_ENABLED', undefined);
    const disabledEnv = getEnv();
    expect(disabledEnv.DYNATRACE_RUM_ENABLED).toBe('false');

    deleteSingleton('serverEnv');
    vi.stubEnv('DYNATRACE_RUM_ENABLED', 'true');
    vi.stubEnv('DYNATRACE_RUM_SCRIPT_URI', 'https://dynatrace.example.test/jstag/managed/21a07aef-852b-4d9b-aa87-ee5f8b79f8c9/4ea9adea09b9c11e_complete.js');

    const container = new Container();
    container.load(createConfigsContainerModule());
    const rumConfig = container.get(TYPES.DynatraceRumConfig);

    expect(rumConfig.enabled).toBe(true);
    assert(rumConfig.settings.enabled);
    expect(rumConfig.settings.managedOrigin).toBe('https://dynatrace.example.test');
    expect(rumConfig.settings.environmentId).toBe('21a07aef-852b-4d9b-aa87-ee5f8b79f8c9');
    expect(rumConfig.settings.applicationId).toBe('4ea9adea09b9c11e');
    expect(rumConfig.settings.completeScriptUrl.href).toBe('https://dynatrace.example.test/jstag/managed/21a07aef-852b-4d9b-aa87-ee5f8b79f8c9/4ea9adea09b9c11e_complete.js');
    expect(rumConfig.settings.beaconUrl.href).toBe('https://dynatrace.example.test/bf/21a07aef-852b-4d9b-aa87-ee5f8b79f8c9');
  });

  it('defaults SESSION_STORAGE_CACHE_TTL_SECONDS to 300, treats blank per-namespace TTL overrides as unset, and binds SessionStorageConfig as a singleton in DI', () => {
    vi.stubEnv('SESSION_STORAGE_APPEAL_UPLOAD_ELIGIBILITY_TTL_SECONDS', '   ');
    vi.stubEnv('SESSION_STORAGE_LETTERS_TTL_SECONDS', '120');

    const config = getEnv();

    expect(config.SESSION_STORAGE_CACHE_TTL_SECONDS).toBe(300);
    expect(config.SESSION_STORAGE_APPEAL_UPLOAD_ELIGIBILITY_TTL_SECONDS).toBeUndefined();
    expect(config.SESSION_STORAGE_CLIENT_APPLICATION_TTL_SECONDS).toBeUndefined();
    expect(config.SESSION_STORAGE_LETTERS_TTL_SECONDS).toBe(120);

    const container = new Container();
    container.load(createConfigsContainerModule());
    const sessionStorageConfig = container.get(TYPES.SessionStorageConfig);

    expect(container.get(TYPES.SessionStorageConfig)).toBe(sessionStorageConfig);
    expect(sessionStorageConfig.appealUploadEligibility).toEqual({ storageType: 'fixed', ttlSeconds: 300 });
    expect(sessionStorageConfig.letters).toEqual({ storageType: 'fixed', fixedKey: 'current', ttlSeconds: 120 });
  });
});

describe('createConfigsContainerModule', () => {
  beforeEach(() => {
    deleteSingleton('clientEnv');
  });

  afterEach(() => {
    deleteSingleton('clientEnv');
    vi.unstubAllEnvs();
  });

  it('resolves ClientConfig through the cached server getClientEnv singleton and ignores blank optional URLs', () => {
    vi.stubEnv('ADOBE_ANALYTICS_SRC', '');
    const container = new Container();
    container.load(createConfigsContainerModule());

    const clientConfig = container.get(TYPES.ClientConfig);

    expect(hasSingleton('clientEnv')).toBe(true);
    expect(clientConfig).toBe(getClientEnv());
    expect(clientConfig.ADOBE_ANALYTICS_SRC).toBeUndefined();
  });
});

function configureDefault() {
  vi.stubEnv('INTEROP_DOCUMENT_UPLOAD_PROVIDER', 'default');
  vi.stubEnv('INTEROP_DOCUMENT_UPLOAD_OAUTH_ISSUER', 'https://identity.example.test');
  vi.stubEnv('INTEROP_DOCUMENT_UPLOAD_OAUTH_CLIENT_ID', 'client-id');
  vi.stubEnv('INTEROP_DOCUMENT_UPLOAD_OAUTH_CLIENT_SECRET', 'client-secret');
  vi.stubEnv('INTEROP_DOCUMENT_UPLOAD_OAUTH_SCOPE', 'documents.write');
  vi.stubEnv('EWDU_ENCAPSULATION_PASSWORD', 'password');
}

function stubOidcEnv() {
  vi.stubEnv('AUTH_PROVIDER', 'isams');
  vi.stubEnv('AUTH_ISAMS_ISSUER_URL', 'https://isams.example.test/oauth2');
  vi.stubEnv('AUTH_ISAMS_CLIENT_ID', 'cdcp-isams-client');
  vi.stubEnv('AUTH_JWT_PRIVATE_KEY', privateKey.toString('base64'));
  vi.stubEnv('AUTH_ISAMS_ENCRYPTION_PRIVATE_KEY', encryptionPrivateKey);
  vi.stubEnv('INTEROP_ACCOUNT_MAPPER_BASE_URI', 'https://am-api-dev.dev-dp.dts-stn.com');
}

describe('getEnv auth provider', () => {
  beforeEach(() => {
    deleteSingleton('serverEnv');
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('INTEROP_API_BASE_URI', 'https://interop.example.test');
    vi.stubEnv('INTEROP_API_SUBSCRIPTION_KEY', 'subscription-key');
    vi.stubEnv('AUTH_JWT_PRIVATE_KEY', privateKey.toString('base64'));
    vi.stubEnv('AUTH_JWT_PUBLIC_KEY', publicKey.toString('base64'));
    vi.stubEnv('AUTH_LOGOUT_REDIRECT_URL', 'https://auth.example.test/logout');
    vi.stubEnv('AUTH_RAOIDC_BASE_URL', 'https://auth.example.test');
    vi.stubEnv('AUTH_RAOIDC_CLIENT_ID', 'client-id');
    vi.stubEnv('AUTH_RASCL_LOGOUT_URL', 'https://auth.example.test/signout');
    vi.stubEnv('GC_NOTIFY_API_KEY', 'notify-key');
    vi.stubEnv('INTEROP_DOCUMENT_UPLOAD_PROVIDER', 'mock');
    vi.stubEnv('ENABLED_MOCKS', '');
    vi.stubEnv('AUTH_PROVIDER', '');
    vi.stubEnv('AUTH_ISAMS_MAX_AGE_SECONDS', undefined);
    vi.stubEnv('AUTH_ISAMS_REQUEST_TIMEOUT_SECONDS', undefined);
    vi.stubEnv('AUTH_ISAMS_CLOCK_TOLERANCE_SECONDS', undefined);
    vi.stubEnv('AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_EN', undefined);
    vi.stubEnv('AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_FR', undefined);
    vi.stubEnv('INTEROP_ACCOUNT_MAPPER_PROVIDER', undefined);
    vi.stubEnv('INTEROP_ACCOUNT_MAPPER_BASE_URI', undefined);
    vi.stubEnv('INTEROP_ACCOUNT_MAPPER_USERINFO_PATHNAME', undefined);
    vi.stubEnv('INTEROP_ACCOUNT_MAPPER_SUBSCRIPTION_KEY', undefined);
  });

  afterEach(() => {
    deleteSingleton('serverEnv');
    vi.unstubAllEnvs();
  });

  it('defaults to raoidc when AUTH_PROVIDER is omitted', () => {
    expect(getEnv()).toMatchObject({
      AUTH_PROVIDER: 'raoidc',
      AUTH_LOGOUT_REDIRECT_URL: 'https://auth.example.test/logout',
      AUTH_RAOIDC_BASE_URL: 'https://auth.example.test',
      AUTH_RAOIDC_CLIENT_ID: 'client-id',
      AUTH_RAOIDC_METADATA_CACHE_TTL_SECONDS: 600,
    });
  });

  it('keeps the existing default-plus-ENABLED_MOCKS=raoidc configuration working', () => {
    vi.stubEnv('ENABLED_MOCKS', 'raoidc');

    expect(getEnv()).toMatchObject({ AUTH_PROVIDER: 'raoidc', ENABLED_MOCKS: ['raoidc'] });
  });

  it.each(['AUTH_JWT_PRIVATE_KEY', 'AUTH_LOGOUT_REDIRECT_URL', 'AUTH_RAOIDC_BASE_URL', 'AUTH_RAOIDC_CLIENT_ID'])('requires %s for AUTH_PROVIDER=raoidc', (name) => {
    vi.stubEnv('AUTH_PROVIDER', 'raoidc');
    vi.stubEnv(name, ' ');

    expect(() => getEnv()).toThrow('Invalid application configuration');
  });

  it.each([
    ['a value that is not a key', 'not-a-key'],
    ['a PEM-wrapped RSA private key', generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey],
    ['a base64 EC private key', generateKeyPairSync('ec', { namedCurve: 'P-256', privateKeyEncoding: { type: 'pkcs8', format: 'der' }, publicKeyEncoding: { type: 'spki', format: 'der' } }).privateKey.toString('base64')],
  ])('rejects %s for AUTH_PROVIDER=raoidc', (_label, value) => {
    vi.stubEnv('AUTH_PROVIDER', 'raoidc');
    vi.stubEnv('AUTH_JWT_PRIVATE_KEY', value);

    expect(() => getEnv()).toThrow('Invalid application configuration');
  });

  it('accepts AUTH_PROVIDER=isams with its settings, keeps the keys redacted and drops the RAOIDC settings', () => {
    stubOidcEnv();
    const env = getEnv();

    expect(env).toMatchObject({
      AUTH_PROVIDER: 'isams',
      AUTH_ISAMS_ISSUER_URL: 'https://isams.example.test/oauth2',
      AUTH_ISAMS_DISCOVERY_CACHE_TTL_SECONDS: 0,
      AUTH_ISAMS_CLIENT_ID: 'cdcp-isams-client',
      AUTH_ISAMS_SCOPE: 'openid profile email account-mapper:read',
      AUTH_ISAMS_CLIENT_ASSERTION_AUDIENCE: 'token-endpoint',
      AUTH_ISAMS_MAX_AGE_SECONDS: 1200,
      AUTH_ISAMS_REQUEST_TIMEOUT_SECONDS: 10,
      AUTH_ISAMS_CLOCK_TOLERANCE_SECONDS: 30,
      AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_EN: 'https://www.canada.ca/en/employment-social-development/services/my-account/logout.html',
      AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_FR: 'https://www.canada.ca/fr/emploi-developpement-social/services/mon-dossier/deconnexion.html',
      INTEROP_ACCOUNT_MAPPER_PROVIDER: 'default',
      INTEROP_ACCOUNT_MAPPER_BASE_URI: 'https://am-api-dev.dev-dp.dts-stn.com',
      INTEROP_ACCOUNT_MAPPER_USERINFO_PATHNAME: '/api/v1/sp/userinfo',
    });
    assert(env.AUTH_PROVIDER === 'isams');
    expect(Redacted.isRedacted(env.AUTH_JWT_PRIVATE_KEY)).toBe(true);
    expect(Redacted.isRedacted(env.AUTH_ISAMS_ENCRYPTION_PRIVATE_KEY)).toBe(true);
    expect(env).not.toHaveProperty('AUTH_LOGOUT_REDIRECT_URL');
    expect(env).not.toHaveProperty('AUTH_RAOIDC_BASE_URL');
    expect(env).not.toHaveProperty('AUTH_RAOIDC_CLIENT_ID');
    expect(env).not.toHaveProperty('AUTH_RAOIDC_METADATA_CACHE_TTL_SECONDS');
  });

  it('normalizes AUTH_ISAMS_SCOPE and accepts additional iSAMS scopes', () => {
    stubOidcEnv();
    vi.stubEnv('AUTH_ISAMS_SCOPE', '  openid   profile  email  account-mapper:read  verified_claims ');

    expect(getEnv()).toMatchObject({ AUTH_ISAMS_SCOPE: 'openid profile email account-mapper:read verified_claims' });
  });

  it('requires account-mapper:read in AUTH_ISAMS_SCOPE when INTEROP_ACCOUNT_MAPPER_PROVIDER=default', () => {
    stubOidcEnv();
    vi.stubEnv('AUTH_ISAMS_SCOPE', 'openid profile email');

    expect(() => getEnv()).toThrow('AUTH_ISAMS_SCOPE');
  });

  it('allows AUTH_ISAMS_SCOPE without account-mapper:read when INTEROP_ACCOUNT_MAPPER_PROVIDER=mock', () => {
    stubOidcEnv();
    vi.stubEnv('INTEROP_ACCOUNT_MAPPER_PROVIDER', 'mock');
    vi.stubEnv('AUTH_ISAMS_SCOPE', 'openid profile email');

    expect(getEnv()).toMatchObject({ AUTH_ISAMS_SCOPE: 'openid profile email', INTEROP_ACCOUNT_MAPPER_PROVIDER: 'mock' });
  });

  it('accepts a positive OIDC discovery cache TTL in seconds', () => {
    stubOidcEnv();
    vi.stubEnv('AUTH_ISAMS_DISCOVERY_CACHE_TTL_SECONDS', '600');

    expect(getEnv()).toMatchObject({ AUTH_ISAMS_DISCOVERY_CACHE_TTL_SECONDS: 600 });
  });

  it('defaults iSAMS request timeout and clock tolerance when empty and accepts custom overrides', () => {
    stubOidcEnv();
    vi.stubEnv('AUTH_ISAMS_REQUEST_TIMEOUT_SECONDS', '');
    vi.stubEnv('AUTH_ISAMS_CLOCK_TOLERANCE_SECONDS', '');
    expect(getEnv()).toMatchObject({ AUTH_ISAMS_REQUEST_TIMEOUT_SECONDS: 10, AUTH_ISAMS_CLOCK_TOLERANCE_SECONDS: 30 });

    deleteSingleton('serverEnv');
    vi.stubEnv('AUTH_ISAMS_REQUEST_TIMEOUT_SECONDS', '25');
    vi.stubEnv('AUTH_ISAMS_CLOCK_TOLERANCE_SECONDS', '0');
    expect(getEnv()).toMatchObject({ AUTH_ISAMS_REQUEST_TIMEOUT_SECONDS: 25, AUTH_ISAMS_CLOCK_TOLERANCE_SECONDS: 0 });
  });

  it('defaults AUTH_ISAMS_MAX_AGE_SECONDS to 1200 when empty and accepts a custom positive integer', () => {
    stubOidcEnv();
    vi.stubEnv('AUTH_ISAMS_MAX_AGE_SECONDS', '');
    expect(getEnv()).toMatchObject({ AUTH_ISAMS_MAX_AGE_SECONDS: 1200 });

    deleteSingleton('serverEnv');
    vi.stubEnv('AUTH_ISAMS_MAX_AGE_SECONDS', '900');
    expect(getEnv()).toMatchObject({ AUTH_ISAMS_MAX_AGE_SECONDS: 900 });
  });

  it.each([
    ['AUTH_ISAMS_MAX_AGE_SECONDS', '0'],
    ['AUTH_ISAMS_MAX_AGE_SECONDS', '-60'],
    ['AUTH_ISAMS_MAX_AGE_SECONDS', '12.5'],
    ['AUTH_ISAMS_MAX_AGE_SECONDS', 'abc'],
    ['AUTH_ISAMS_REQUEST_TIMEOUT_SECONDS', '0'],
    ['AUTH_ISAMS_REQUEST_TIMEOUT_SECONDS', '-5'],
    ['AUTH_ISAMS_REQUEST_TIMEOUT_SECONDS', '61'],
    ['AUTH_ISAMS_REQUEST_TIMEOUT_SECONDS', '10.5'],
    ['AUTH_ISAMS_CLOCK_TOLERANCE_SECONDS', '-1'],
    ['AUTH_ISAMS_CLOCK_TOLERANCE_SECONDS', '121'],
    ['AUTH_ISAMS_CLOCK_TOLERANCE_SECONDS', '15.5'],
  ])('rejects invalid %s=%s', (name, value) => {
    stubOidcEnv();
    vi.stubEnv(name, value);

    expect(() => getEnv()).toThrow(name);
  });

  it('preserves verbatim HTTPS intermediary SLO URIs for EN and FR post-logout redirects', () => {
    stubOidcEnv();
    const enUri = 'https://isams.example.test/flows/isams_slo?post_logout_uri=https%3A%2F%2Fcdcp.example.test%2Fen';
    const frUri = 'https://isams.example.test/flows/isams_slo?post_logout_uri=https%3A%2F%2Fcdcp.example.test%2Ffr';
    vi.stubEnv('AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_EN', `  ${enUri}  `);
    vi.stubEnv('AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_FR', `  ${frUri}  `);

    const env = getEnv();
    assert(env.AUTH_PROVIDER === 'isams');
    expect(env.AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_EN).toBe(enUri);
    expect(env.AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_FR).toBe(frUri);
  });

  it('falls back to the default Canada.ca MSCA logout URLs when iSAMS post-logout redirect URIs are empty', () => {
    stubOidcEnv();
    vi.stubEnv('AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_EN', '');
    vi.stubEnv('AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_FR', '');

    const env = getEnv();
    assert(env.AUTH_PROVIDER === 'isams');
    expect(env.AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_EN).toBe('https://www.canada.ca/en/employment-social-development/services/my-account/logout.html');
    expect(env.AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_FR).toBe('https://www.canada.ca/fr/emploi-developpement-social/services/mon-dossier/deconnexion.html');
  });

  it.each([
    ['unparseable EN URI', 'AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_EN', 'not-a-url'],
    ['non-HTTPS EN URI', 'AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_EN', 'http://isams.example.test/flows/isams_slo'],
    ['credential-bearing EN URI', 'AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_EN', 'https://user:pass@isams.example.test/flows/isams_slo'],
    ['fragment-bearing EN URI', 'AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_EN', 'https://isams.example.test/flows/isams_slo#frag'],
    ['newline-bearing EN URI', 'AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_EN', 'https://isams.example.test/flows/isams_slo\n?post_logout_uri=x'],
    ['space-bearing EN URI', 'AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_EN', 'https://isams.example.test/flows/isams slo'],
    ['non-HTTPS FR URI', 'AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_FR', 'http://isams.example.test/flows/isams_slo'],
    ['fragment-bearing FR URI', 'AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_FR', 'https://isams.example.test/flows/isams_slo#'],
  ])('rejects an invalid iSAMS post-logout redirect URI (%s)', (_label, name, value) => {
    stubOidcEnv();
    vi.stubEnv(name, value);

    expect(() => getEnv()).toThrow(name);
  });

  it('accepts the AccountMapper mock with empty base URI and independently of ENABLED_MOCKS', () => {
    stubOidcEnv();
    vi.stubEnv('INTEROP_ACCOUNT_MAPPER_PROVIDER', 'mock');
    vi.stubEnv('INTEROP_ACCOUNT_MAPPER_BASE_URI', '');
    vi.stubEnv('ENABLED_MOCKS', 'cct');

    expect(getEnv()).toMatchObject({ INTEROP_ACCOUNT_MAPPER_PROVIDER: 'mock', ENABLED_MOCKS: ['cct'] });
  });

  it('rejects reusing the same RSA key for signing and UserInfo encryption even across PEM and base64 DER encodings', () => {
    stubOidcEnv();
    const signingKeyPem = createPrivateKey({ key: privateKey, format: 'der', type: 'pkcs8' }).export({ type: 'pkcs8', format: 'pem' }).toString();
    vi.stubEnv('AUTH_ISAMS_ENCRYPTION_PRIVATE_KEY', signingKeyPem);

    expect(() => getEnv()).toThrow('AUTH_ISAMS_ENCRYPTION_PRIVATE_KEY');
  });

  it('requires INTEROP_ACCOUNT_MAPPER_BASE_URI when INTEROP_ACCOUNT_MAPPER_PROVIDER=default', () => {
    stubOidcEnv();
    vi.stubEnv('INTEROP_ACCOUNT_MAPPER_BASE_URI', '');

    expect(() => getEnv()).toThrow('INTEROP_ACCOUNT_MAPPER_BASE_URI');
  });

  it.each([
    ['non-HTTPS', 'http://am-api-dev.dev-dp.dts-stn.com'],
    ['trailing query delimiter', 'https://am-api-dev.dev-dp.dts-stn.com?'],
    ['trailing fragment delimiter', 'https://am-api-dev.dev-dp.dts-stn.com#'],
  ])('rejects an invalid AccountMapper base URI (%s)', (_label, uri) => {
    stubOidcEnv();
    vi.stubEnv('INTEROP_ACCOUNT_MAPPER_BASE_URI', uri);

    expect(() => getEnv()).toThrow('INTEROP_ACCOUNT_MAPPER_BASE_URI');
  });

  it('redacts the optional AccountMapper APIM subscription key when configured', () => {
    stubOidcEnv();
    vi.stubEnv('INTEROP_ACCOUNT_MAPPER_SUBSCRIPTION_KEY', '  apim-key  ');

    const env = getEnv();
    assert(env.AUTH_PROVIDER === 'isams');
    expect(env.INTEROP_ACCOUNT_MAPPER_SUBSCRIPTION_KEY).toBeDefined();
    expect(Redacted.isRedacted(env.INTEROP_ACCOUNT_MAPPER_SUBSCRIPTION_KEY)).toBe(true);
    expect(Redacted.value(env.INTEROP_ACCOUNT_MAPPER_SUBSCRIPTION_KEY!)).toBe('apim-key');
  });

  it('treats empty AccountMapper APIM subscription key as omitted', () => {
    stubOidcEnv();
    vi.stubEnv('INTEROP_ACCOUNT_MAPPER_SUBSCRIPTION_KEY', '');

    const env = getEnv();
    assert(env.AUTH_PROVIDER === 'isams');
    expect(env.INTEROP_ACCOUNT_MAPPER_SUBSCRIPTION_KEY).toBeUndefined();
  });

  it.each([
    ['embedded newline', 'apim\nkey'],
    ['non-ASCII character', 'apim-clé'],
  ])('rejects AccountMapper APIM subscription key with %s', (_label, value) => {
    stubOidcEnv();
    vi.stubEnv('INTEROP_ACCOUNT_MAPPER_SUBSCRIPTION_KEY', value);

    expect(() => getEnv()).toThrow('INTEROP_ACCOUNT_MAPPER_SUBSCRIPTION_KEY');
  });

  it('rejects an unsupported AccountMapper provider for iSAMS', () => {
    stubOidcEnv();
    vi.stubEnv('INTEROP_ACCOUNT_MAPPER_PROVIDER', 'fake');

    expect(() => getEnv()).toThrow('INTEROP_ACCOUNT_MAPPER_PROVIDER');
  });

  it('rejects account-mapper in ENABLED_MOCKS', () => {
    stubOidcEnv();
    vi.stubEnv('ENABLED_MOCKS', 'account-mapper');

    expect(() => getEnv()).toThrow('ENABLED_MOCKS');
  });

  it('ignores the iSAMS AccountMapper setting for RAOIDC', () => {
    vi.stubEnv('INTEROP_ACCOUNT_MAPPER_PROVIDER', 'mock');

    expect(getEnv()).not.toHaveProperty('INTEROP_ACCOUNT_MAPPER_PROVIDER');
  });

  it('accepts AUTH_PROVIDER=isams without the RAOIDC settings', () => {
    stubOidcEnv();
    vi.stubEnv('AUTH_LOGOUT_REDIRECT_URL', '');
    vi.stubEnv('AUTH_RAOIDC_BASE_URL', '');
    vi.stubEnv('AUTH_RAOIDC_CLIENT_ID', '');
    vi.stubEnv('AUTH_RAOIDC_METADATA_CACHE_TTL_SECONDS', '');

    expect(getEnv().AUTH_PROVIDER).toBe('isams');
  });

  it.each(['AUTH_ISAMS_ISSUER_URL', 'AUTH_ISAMS_CLIENT_ID', 'AUTH_JWT_PRIVATE_KEY', 'AUTH_ISAMS_ENCRYPTION_PRIVATE_KEY'])('requires %s for AUTH_PROVIDER=isams', (name) => {
    stubOidcEnv();
    vi.stubEnv(name, '');

    expect(() => getEnv()).toThrow('Invalid application configuration');
  });

  it.each([
    ['an HTTP issuer', 'AUTH_ISAMS_ISSUER_URL', 'http://isams.example.test/oauth2'],
    ['a discovery-document issuer', 'AUTH_ISAMS_ISSUER_URL', 'https://isams.example.test/oauth2/.well-known/openid-configuration'],
    ['a negative discovery cache TTL', 'AUTH_ISAMS_DISCOVERY_CACHE_TTL_SECONDS', '-1'],
    ['a discovery cache TTL above ten minutes', 'AUTH_ISAMS_DISCOVERY_CACHE_TTL_SECONDS', '601'],
    ['a private key that is not a key', 'AUTH_JWT_PRIVATE_KEY', 'not-a-key'],
    ['a short RSA private key', 'AUTH_JWT_PRIVATE_KEY', generateKeyPairSync('rsa', { modulusLength: 1024, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey],
    ['an EC private key', 'AUTH_JWT_PRIVATE_KEY', generateKeyPairSync('ec', { namedCurve: 'P-256', privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey],
    ['an encryption key that is not a key', 'AUTH_ISAMS_ENCRYPTION_PRIVATE_KEY', 'not-a-key'],
    ['a short RSA encryption key', 'AUTH_ISAMS_ENCRYPTION_PRIVATE_KEY', generateKeyPairSync('rsa', { modulusLength: 1024, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey],
    ['a scope list missing openid', 'AUTH_ISAMS_SCOPE', 'profile email'],
    ['a scope list with duplicate tokens', 'AUTH_ISAMS_SCOPE', 'openid profile openid'],
    ['a scope list with invalid characters', 'AUTH_ISAMS_SCOPE', 'openid "profile"'],
    ['an unknown client assertion audience', 'AUTH_ISAMS_CLIENT_ASSERTION_AUDIENCE', 'client'],
  ])('rejects %s for AUTH_PROVIDER=isams', (_label, name, value) => {
    stubOidcEnv();
    vi.stubEnv(name, value);

    expect(() => getEnv()).toThrow('Invalid application configuration');
  });

  it.each(['RAOIDC', 'mock', 'oidc', 'none', 'mock,raoidc'])('rejects the unknown AUTH_PROVIDER %s', (provider) => {
    vi.stubEnv('AUTH_PROVIDER', provider);

    expect(() => getEnv()).toThrow('Invalid application configuration');
  });
});
