import { Option, Redacted } from 'effect';
import { inspect } from 'node:util';
import { Response } from 'undici';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { DefaultAccountMapperRepository, MockAccountMapperRepository } from '~/.server/auth/account-mapper-repository';
import type { AccountMapperRepository } from '~/.server/auth/account-mapper-repository';
import { AccountMapperRepositoryDefaultConfig } from '~/.server/auth/account-mapper-repository-default-config';
import type { AccountMapperRepositoryDefaultConfigServerConfig } from '~/.server/auth/account-mapper-repository-default-config';
import { DefaultAccountMapperService } from '~/.server/auth/account-mapper-service';
import {
  DEFAULT_ACCOUNT_MAPPER_USERINFO_PATHNAME,
  DEFAULT_ISAMS_CLOCK_TOLERANCE_SECONDS,
  DEFAULT_ISAMS_MAX_AGE_SECONDS,
  DEFAULT_ISAMS_POST_LOGOUT_REDIRECT_URI_EN,
  DEFAULT_ISAMS_POST_LOGOUT_REDIRECT_URI_FR,
  DEFAULT_ISAMS_REQUEST_TIMEOUT_SECONDS,
  DEFAULT_ISAMS_SCOPE,
  DEFAULT_ISAMS_SESSION_MAX_LIFETIME_SECONDS,
} from '~/.server/auth/auth-provider-config-schema';
import { DefaultAccountMapperDtoMapper } from '~/.server/domain/mappers';
import { AccountMapperHealthCheck } from '~/.server/health';
import type { HttpClient } from '~/.server/http/http-client';
import type { Logger } from '~/.server/logging';
import { ErrorCodes } from '~/errors/error-codes';
import { isValidSin } from '~/utils/sin-utils';

import { createTestCacheFactory } from '../caching/fixtures/test-cache-factory';

const logger = vi.hoisted(() => ({ trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn() }));

vi.mock(import('~/.server/logging'), async (importOriginal) => ({
  ...(await importOriginal()),
  createLogger: () => logger as unknown as Logger,
}));

const baseUri = 'https://am-api-dev.dev-dp.dts-stn.com';
const proxyUrl = 'http://proxy.example.test:3128';
const accessToken = Redacted.make('synthetic-access-token');
const subscriptionKey = Redacted.make('synthetic-apim-key');
const syntheticUserInfo = { applicationGuid: 'synthetic-app-guid', sin: '900000001', uid: 'synthetic-uid' };

type OidcAccountMapperConfig = Extract<AccountMapperRepositoryDefaultConfigServerConfig, { AUTH_PROVIDER: 'isams' }>;

function createServerConfig(overrides: Partial<OidcAccountMapperConfig> = {}): OidcAccountMapperConfig {
  return {
    HTTP_PROXY_URL: proxyUrl,
    AUTH_PROVIDER: 'isams',
    AUTH_JWT_PRIVATE_KEY: Redacted.make('synthetic-signing-key'),
    AUTH_ISAMS_ISSUER_URL: 'https://isams.example.test/oauth2',
    AUTH_ISAMS_DISCOVERY_CACHE_TTL_SECONDS: 0,
    AUTH_ISAMS_CLIENT_ID: 'cdcp-isams-client',
    AUTH_ISAMS_SIGNING_KEY_ID: 'cdcp-isams-test-sig',
    AUTH_ISAMS_ENCRYPTION_PRIVATE_KEY: Redacted.make('synthetic-encryption-key'),
    AUTH_ISAMS_SCOPE: DEFAULT_ISAMS_SCOPE,
    AUTH_ISAMS_CLIENT_ASSERTION_AUDIENCE: 'token-endpoint',
    AUTH_ISAMS_MAX_AGE_SECONDS: DEFAULT_ISAMS_MAX_AGE_SECONDS,
    AUTH_ISAMS_REQUEST_TIMEOUT_SECONDS: DEFAULT_ISAMS_REQUEST_TIMEOUT_SECONDS,
    AUTH_ISAMS_CLOCK_TOLERANCE_SECONDS: DEFAULT_ISAMS_CLOCK_TOLERANCE_SECONDS,
    AUTH_ISAMS_SESSION_MAX_LIFETIME_SECONDS: DEFAULT_ISAMS_SESSION_MAX_LIFETIME_SECONDS,
    AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_EN: DEFAULT_ISAMS_POST_LOGOUT_REDIRECT_URI_EN,
    AUTH_ISAMS_POST_LOGOUT_REDIRECT_URI_FR: DEFAULT_ISAMS_POST_LOGOUT_REDIRECT_URI_FR,
    INTEROP_ACCOUNT_MAPPER_PROVIDER: 'default',
    INTEROP_ACCOUNT_MAPPER_BASE_URI: baseUri,
    INTEROP_ACCOUNT_MAPPER_USERINFO_PATHNAME: DEFAULT_ACCOUNT_MAPPER_USERINFO_PATHNAME,
    ...overrides,
  };
}

function createRepositoryConfig(overrides: Partial<OidcAccountMapperConfig> = {}): AccountMapperRepositoryDefaultConfig {
  return new AccountMapperRepositoryDefaultConfig(createServerConfig(overrides));
}

describe('AccountMapperRepositoryDefaultConfig', () => {
  it('rejects construction without AUTH_PROVIDER=isams, default provider, and base URI', () => {
    expect(
      () =>
        new AccountMapperRepositoryDefaultConfig({
          HTTP_PROXY_URL: proxyUrl,
          AUTH_PROVIDER: 'raoidc',
          AUTH_JWT_PRIVATE_KEY: Redacted.make('synthetic-signing-key'),
          AUTH_LOGOUT_REDIRECT_URL: 'https://auth.example.test/logout',
          AUTH_RAOIDC_BASE_URL: 'https://auth.example.test',
          AUTH_RAOIDC_CLIENT_ID: 'client-id',
          AUTH_RAOIDC_METADATA_CACHE_TTL_SECONDS: 600,
        }),
    ).toThrow(expect.objectContaining({ errorCode: ErrorCodes.PLT_CONFIG_AUTH_PROVIDER_INVALID }));
    expect(() => new AccountMapperRepositoryDefaultConfig(createServerConfig({ INTEROP_ACCOUNT_MAPPER_BASE_URI: undefined }))).toThrow(expect.objectContaining({ errorCode: ErrorCodes.PLT_CONFIG_AUTH_PROVIDER_INVALID }));
    expect(() => new AccountMapperRepositoryDefaultConfig(createServerConfig({ INTEROP_ACCOUNT_MAPPER_PROVIDER: 'mock' }))).toThrow(expect.objectContaining({ errorCode: ErrorCodes.PLT_CONFIG_AUTH_PROVIDER_INVALID }));
  });
});

describe('DefaultAccountMapperRepository', () => {
  let httpClient: ReturnType<typeof mock<HttpClient>>;
  let repository: DefaultAccountMapperRepository;

  beforeEach(() => {
    httpClient = mock<HttpClient>();
    repository = new DefaultAccountMapperRepository(createRepositoryConfig(), httpClient);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('fetches and validates the UserInfoResponse entity without an APIM key when unconfigured', async () => {
    httpClient.instrumentedFetch.mockResolvedValue(new Response(JSON.stringify(syntheticUserInfo), { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } }));

    const result = await repository.getUserInfo({ accessToken });

    expect(httpClient.instrumentedFetch).toHaveBeenCalledExactlyOnceWith(
      'http.client.account-mapper.gets',
      `${baseUri}/api/v1/sp/userinfo`,
      expect.objectContaining({
        method: 'GET',
        headers: { Accept: 'application/json', Authorization: `Bearer ${Redacted.value(accessToken)}` },
        proxyUrl,
        redirect: 'error',
        retryOptions: { retries: 0, retryConditions: {} },
      }),
    );
    expect(result).toEqual({ applicationGuid: syntheticUserInfo.applicationGuid, sin: Redacted.make(syntheticUserInfo.sin), uid: syntheticUserInfo.uid });
    expect(Redacted.isRedacted(result.sin)).toBe(true);
    expect(Redacted.value(result.sin)).toBe(syntheticUserInfo.sin);
  });

  it('preserves APIM base path prefixes, sends Ocp-Apim-Subscription-Key when configured, and accepts null uid', async () => {
    repository = new DefaultAccountMapperRepository(
      createRepositoryConfig({
        INTEROP_ACCOUNT_MAPPER_BASE_URI: 'https://apim.example.test/account-mapper/',
        INTEROP_ACCOUNT_MAPPER_SUBSCRIPTION_KEY: subscriptionKey,
      }),
      httpClient,
    );
    httpClient.instrumentedFetch.mockResolvedValue(Response.json({ applicationGuid: syntheticUserInfo.applicationGuid, sin: syntheticUserInfo.sin, uid: null }));

    const result = await repository.getUserInfo({ accessToken });

    expect(httpClient.instrumentedFetch).toHaveBeenCalledExactlyOnceWith(
      'http.client.account-mapper.gets',
      'https://apim.example.test/account-mapper/api/v1/sp/userinfo',
      expect.objectContaining({
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${Redacted.value(accessToken)}`,
          'Ocp-Apim-Subscription-Key': Redacted.value(subscriptionKey),
        },
      }),
    );
    expect(result).toEqual({ applicationGuid: syntheticUserInfo.applicationGuid, sin: Redacted.make(syntheticUserInfo.sin), uid: null });
  });

  it('sends X-SSO-Correlation-Id when valid', async () => {
    httpClient.instrumentedFetch.mockResolvedValue(Response.json(syntheticUserInfo));

    await repository.getUserInfo({ accessToken, ssoCorrelationId: 'sso-corr-123' });

    expect(httpClient.instrumentedFetch).toHaveBeenCalledExactlyOnceWith(
      'http.client.account-mapper.gets',
      `${baseUri}/api/v1/sp/userinfo`,
      expect.objectContaining({
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${Redacted.value(accessToken)}`,
          'X-SSO-Correlation-Id': 'sso-corr-123',
        },
      }),
    );
  });

  it.each(['bad\r\nheader', '900000001'])('omits unsafe or SIN-shaped X-SSO-Correlation-Id (%j)', async (unsafe) => {
    httpClient.instrumentedFetch.mockResolvedValue(Response.json(syntheticUserInfo));

    await repository.getUserInfo({ accessToken, ssoCorrelationId: unsafe });

    expect(httpClient.instrumentedFetch).toHaveBeenCalledExactlyOnceWith(
      'http.client.account-mapper.gets',
      `${baseUri}/api/v1/sp/userinfo`,
      expect.objectContaining({
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${Redacted.value(accessToken)}`,
        },
      }),
    );
  });

  it.each([
    ['absent uid', { applicationGuid: syntheticUserInfo.applicationGuid, sin: syntheticUserInfo.sin }],
    ['empty uid', { applicationGuid: syntheticUserInfo.applicationGuid, sin: syntheticUserInfo.sin, uid: '' }],
    ['whitespace uid', { applicationGuid: syntheticUserInfo.applicationGuid, sin: syntheticUserInfo.sin, uid: '   ' }],
  ])('normalizes %s to null', async (_label, payload) => {
    httpClient.instrumentedFetch.mockResolvedValue(Response.json(payload));

    const result = await repository.getUserInfo({ accessToken });

    expect(result).toEqual({ applicationGuid: syntheticUserInfo.applicationGuid, sin: Redacted.make(syntheticUserInfo.sin), uid: null });
  });

  it('cancels the unread body and fails on non-200 HTTP responses', async () => {
    const cancel = vi.fn().mockResolvedValue(undefined);
    const response = new Response(JSON.stringify(syntheticUserInfo), { status: 401, headers: { 'content-type': 'application/json' } });
    Object.defineProperty(response, 'body', { value: { cancel } });
    httpClient.instrumentedFetch.mockResolvedValue(response);

    const call = repository.getUserInfo({ accessToken });
    await expect(call).rejects.toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_ACCOUNT_MAPPER_FETCH_FAILED, httpStatusCode: 502, meta: { reason: 'account_mapper_http_401' } });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('cancels the unread body and fails on non-JSON content types', async () => {
    const cancel = vi.fn().mockResolvedValue(undefined);
    const response = new Response('<html>error</html>', { status: 200, headers: { 'content-type': 'text/html' } });
    Object.defineProperty(response, 'body', { value: { cancel } });
    httpClient.instrumentedFetch.mockResolvedValue(response);

    await expect(repository.getUserInfo({ accessToken })).rejects.toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_ACCOUNT_MAPPER_INVALID, httpStatusCode: 502, meta: { reason: 'account_mapper_content_type_invalid' } });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('reports transport failures without leaking the bearer token, APIM key, or error details', async () => {
    repository = new DefaultAccountMapperRepository(createRepositoryConfig({ INTEROP_ACCOUNT_MAPPER_SUBSCRIPTION_KEY: subscriptionKey }), httpClient);
    httpClient.instrumentedFetch.mockRejectedValue(new Error(`upstream failed for ${Redacted.value(accessToken)} ${Redacted.value(subscriptionKey)}`));

    const call = repository.getUserInfo({ accessToken });
    await expect(call).rejects.toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_ACCOUNT_MAPPER_FETCH_FAILED, httpStatusCode: 502, meta: { reason: 'account_mapper_request_failed' } });
    const serialized = await call.catch((error: unknown) => inspect([error, Object.values(logger).map((fn) => fn.mock.calls)]));
    expect(serialized).not.toContain(Redacted.value(accessToken));
    expect(serialized).not.toContain(Redacted.value(subscriptionKey));
  });

  it('reports body read failures separately from malformed JSON', async () => {
    const response = new Response(null, { status: 200, headers: { 'content-type': 'application/json' } });
    vi.spyOn(response, 'json').mockRejectedValue(new Error('stream aborted'));
    httpClient.instrumentedFetch.mockResolvedValue(response);

    await expect(repository.getUserInfo({ accessToken })).rejects.toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_ACCOUNT_MAPPER_FETCH_FAILED, httpStatusCode: 502, meta: { reason: 'account_mapper_body_read_failed' } });
  });

  it.each([
    ['null applicationGuid', { applicationGuid: null, sin: syntheticUserInfo.sin, uid: syntheticUserInfo.uid }, 'account_mapper_application_guid_missing'],
    ['whitespace in applicationGuid', { applicationGuid: 'has space', sin: syntheticUserInfo.sin, uid: syntheticUserInfo.uid }, 'account_mapper_application_guid_invalid'],
    ['blank applicationGuid', { applicationGuid: '', sin: syntheticUserInfo.sin, uid: syntheticUserInfo.uid }, 'account_mapper_application_guid_invalid'],
    ['null sin', { applicationGuid: syntheticUserInfo.applicationGuid, sin: null, uid: syntheticUserInfo.uid }, 'account_mapper_sin_missing'],
    ['formatted SIN with hyphens', { applicationGuid: syntheticUserInfo.applicationGuid, sin: '900-000-001', uid: syntheticUserInfo.uid }, 'account_mapper_sin_invalid'],
    ['invalid SIN checksum', { applicationGuid: syntheticUserInfo.applicationGuid, sin: '900000002', uid: syntheticUserInfo.uid }, 'account_mapper_sin_invalid'],
  ])('rejects %s with safe WARN diagnostics and without leaking payload values', async (_label, payload, expectedReason) => {
    httpClient.instrumentedFetch.mockResolvedValue(Response.json(payload));

    const call = repository.getUserInfo({ accessToken });
    await expect(call).rejects.toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_ACCOUNT_MAPPER_INVALID, httpStatusCode: 502, meta: { reason: expectedReason } });
    expect(logger.warn).toHaveBeenCalledWith('iSAMS AccountMapper response is invalid', { 'error.type': expectedReason });
    const serialized = await call.catch((error: unknown) => inspect([error, Object.values(logger).map((fn) => fn.mock.calls)]));
    expect(serialized).not.toContain(payload.sin ?? syntheticUserInfo.sin);
    expect(serialized).not.toContain(syntheticUserInfo.applicationGuid);
  });
  it('exposes non-sensitive endpoint metadata', () => {
    expect(repository.getMetadata()).toEqual({
      baseUri: `${baseUri}/`,
      userInfoUrl: `${baseUri}/api/v1/sp/userinfo`,
    });
  });

  it('passes checkHealth when the unauthenticated probe returns 401 and cancels the body', async () => {
    const cancel = vi.fn().mockResolvedValue(undefined);
    const response = new Response('unauthorized', { status: 401 });
    Object.defineProperty(response, 'body', { value: { cancel } });
    httpClient.instrumentedFetch.mockResolvedValue(response);

    await expect(repository.checkHealth()).resolves.toBeUndefined();
    expect(httpClient.instrumentedFetch).toHaveBeenCalledExactlyOnceWith(
      'http.client.account-mapper.health.gets',
      `${baseUri}/api/v1/sp/userinfo`,
      expect.objectContaining({
        method: 'GET',
        headers: { Accept: 'application/json' },
        proxyUrl,
        redirect: 'error',
        retryOptions: { retries: 0, retryConditions: {} },
        expectedStatuses: [401],
      }),
    );
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('fails checkHealth on 503 or transport errors', async () => {
    httpClient.instrumentedFetch.mockResolvedValue(new Response('down', { status: 503 }));

    await expect(repository.checkHealth()).rejects.toMatchObject({
      errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_ACCOUNT_MAPPER_FETCH_FAILED,
      httpStatusCode: 502,
      meta: { reason: 'account_mapper_health_http_503' },
    });

    httpClient.instrumentedFetch.mockRejectedValue(new Error('ECONNREFUSED'));
    await expect(repository.checkHealth()).rejects.toMatchObject({
      errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_ACCOUNT_MAPPER_FETCH_FAILED,
      httpStatusCode: 502,
      meta: { reason: 'account_mapper_health_failed' },
    });
  });
});

describe('MockAccountMapperRepository', () => {
  it('returns a synthetic entity with a redacted Luhn-valid SIN', async () => {
    const repository = new MockAccountMapperRepository();

    const entity = await repository.getUserInfo({ accessToken });

    expect(entity.applicationGuid).toBe('synthetic-account-mapper-guid');
    expect(entity.uid).toBe('synthetic-account-mapper-uid');
    expect(Redacted.isRedacted(entity.sin)).toBe(true);
    expect(isValidSin(Redacted.value(entity.sin))).toBe(true);
    expect(repository.getMetadata()).toEqual({ mockEnabled: 'true' });
    await expect(repository.checkHealth()).resolves.toBeUndefined();
  });
});

describe('AccountMapperHealthCheck', () => {
  it('caches healthy checks in memory and re-checks after failures', async () => {
    const repository = mock<AccountMapperRepository>();
    repository.getMetadata.mockReturnValue({ baseUri: `${baseUri}/`, userInfoUrl: `${baseUri}/api/v1/sp/userinfo` });
    repository.checkHealth.mockRejectedValueOnce(new Error('down')).mockResolvedValue(undefined);

    const healthCheck = new AccountMapperHealthCheck({ HEALTH_CACHE_TTL: 10_000 }, repository, createTestCacheFactory());

    expect(healthCheck.name).toBe('accountMapper');
    expect(healthCheck.metadata).toEqual({ baseUri: `${baseUri}/`, userInfoUrl: `${baseUri}/api/v1/sp/userinfo` });
    await expect(healthCheck.check()).rejects.toThrow('down');
    await expect(healthCheck.check()).resolves.toBeUndefined();
    await expect(healthCheck.check()).resolves.toBeUndefined();
    expect(repository.checkHealth).toHaveBeenCalledTimes(2);
  });
});

describe('DefaultAccountMapperService', () => {
  it('maps request and response via AccountMapperDtoMapper without unwrapping the SIN', async () => {
    const repository = mock<AccountMapperRepository>();
    repository.getUserInfo.mockResolvedValue({ applicationGuid: syntheticUserInfo.applicationGuid, sin: Redacted.make(syntheticUserInfo.sin), uid: syntheticUserInfo.uid });
    const service = new DefaultAccountMapperService(new DefaultAccountMapperDtoMapper(), repository);

    const dto = await service.getUserInfo({ accessToken, ssoCorrelationId: 'sso-corr-service-001' });

    expect(repository.getUserInfo).toHaveBeenCalledExactlyOnceWith({ accessToken, ssoCorrelationId: 'sso-corr-service-001' });
    expect(dto).toEqual({ applicationGuid: syntheticUserInfo.applicationGuid, sin: Redacted.make(syntheticUserInfo.sin), uid: Option.some(syntheticUserInfo.uid) });
    expect(Redacted.isRedacted(dto.sin)).toBe(true);
  });

  it('maps a null entity uid to Option.none() in the response DTO', async () => {
    const repository = mock<AccountMapperRepository>();
    repository.getUserInfo.mockResolvedValue({ applicationGuid: syntheticUserInfo.applicationGuid, sin: Redacted.make(syntheticUserInfo.sin), uid: null });
    const service = new DefaultAccountMapperService(new DefaultAccountMapperDtoMapper(), repository);

    const dto = await service.getUserInfo({ accessToken });

    expect(dto).toEqual({ applicationGuid: syntheticUserInfo.applicationGuid, sin: Redacted.make(syntheticUserInfo.sin), uid: Option.none() });
  });
});
