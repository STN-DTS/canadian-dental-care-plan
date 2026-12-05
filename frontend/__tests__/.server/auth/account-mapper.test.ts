import { Redacted } from 'effect';
import { inspect } from 'node:util';
import { Response } from 'undici';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { DefaultAccountMapperRepository, MockAccountMapperRepository } from '~/.server/auth/account-mapper-repository';
import type { AccountMapperRepository } from '~/.server/auth/account-mapper-repository';
import { DefaultAccountMapperService } from '~/.server/auth/account-mapper-service';
import type { OpenIdServiceConfig } from '~/.server/auth/openid-service-config';
import type { HttpClient } from '~/.server/http';
import type { Logger } from '~/.server/logging';
import { ErrorCodes } from '~/errors/error-codes';
import { isValidSin } from '~/utils/sin-utils';

const logger = vi.hoisted(() => ({ trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn() }));

vi.mock(import('~/.server/logging'), async (importOriginal) => ({
  ...(await importOriginal()),
  createLogger: () => logger as unknown as Logger,
}));

const issuer = new URL('https://isams.example.test/oauth2');
const proxyUrl = 'http://proxy.example.test:3128';
const accessToken = Redacted.make('synthetic-access-token');
const syntheticIdentity = { app_guid: 'synthetic-app-guid', sin: '900000001' };

function createConfig(): OpenIdServiceConfig {
  return { issuer, httpProxyUrl: proxyUrl } as OpenIdServiceConfig;
}

describe('DefaultAccountMapperRepository', () => {
  let httpClient: ReturnType<typeof mock<HttpClient>>;
  let repository: DefaultAccountMapperRepository;

  beforeEach(() => {
    httpClient = mock<HttpClient>();
    repository = new DefaultAccountMapperRepository(createConfig(), httpClient);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('fetches and validates the identity entity and keeps the SIN redacted', async () => {
    httpClient.instrumentedFetch.mockResolvedValue(new Response(JSON.stringify(syntheticIdentity), { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } }));

    const result = await repository.getIdentity({ accessToken });

    expect(httpClient.instrumentedFetch).toHaveBeenCalledExactlyOnceWith(
      'http.client.account-mapper.gets',
      new URL('https://isams.example.test/api/v1/account-mapper/identity'),
      expect.objectContaining({
        method: 'GET',
        headers: { Accept: 'application/json', Authorization: `Bearer ${Redacted.value(accessToken)}` },
        proxyUrl,
        redirect: 'error',
        retryOptions: { retries: 0, retryConditions: {} },
      }),
    );
    expect(result).toEqual({ app_guid: syntheticIdentity.app_guid, sin: Redacted.make(syntheticIdentity.sin) });
    expect(Redacted.isRedacted(result.sin)).toBe(true);
    expect(Redacted.value(result.sin)).toBe(syntheticIdentity.sin);
  });

  it('cancels the unread body and fails on non-200 HTTP responses', async () => {
    const cancel = vi.fn().mockResolvedValue(undefined);
    const response = new Response(JSON.stringify(syntheticIdentity), { status: 401, headers: { 'content-type': 'application/json' } });
    Object.defineProperty(response, 'body', { value: { cancel } });
    httpClient.instrumentedFetch.mockResolvedValue(response);

    const call = repository.getIdentity({ accessToken });
    await expect(call).rejects.toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_ACCOUNT_MAPPER_FETCH_FAILED, httpStatusCode: 502, meta: { reason: 'account_mapper_http_401' } });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('cancels the unread body and fails on non-JSON content types', async () => {
    const cancel = vi.fn().mockResolvedValue(undefined);
    const response = new Response('<html>error</html>', { status: 200, headers: { 'content-type': 'text/html' } });
    Object.defineProperty(response, 'body', { value: { cancel } });
    httpClient.instrumentedFetch.mockResolvedValue(response);

    await expect(repository.getIdentity({ accessToken })).rejects.toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_ACCOUNT_MAPPER_INVALID, httpStatusCode: 502, meta: { reason: 'account_mapper_content_type_invalid' } });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('reports transport failures without leaking the bearer token or error details', async () => {
    httpClient.instrumentedFetch.mockRejectedValue(new Error(`upstream failed for ${Redacted.value(accessToken)}`));

    const call = repository.getIdentity({ accessToken });
    await expect(call).rejects.toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_ACCOUNT_MAPPER_FETCH_FAILED, httpStatusCode: 502, meta: { reason: 'account_mapper_request_failed' } });
    const serialized = await call.catch((error: unknown) => inspect([error, Object.values(logger).map((fn) => fn.mock.calls)]));
    expect(serialized).not.toContain(Redacted.value(accessToken));
  });

  it('reports body read failures separately from malformed JSON', async () => {
    const response = new Response(null, { status: 200, headers: { 'content-type': 'application/json' } });
    vi.spyOn(response, 'json').mockRejectedValue(new Error('stream aborted'));
    httpClient.instrumentedFetch.mockResolvedValue(response);

    await expect(repository.getIdentity({ accessToken })).rejects.toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_ACCOUNT_MAPPER_FETCH_FAILED, httpStatusCode: 502, meta: { reason: 'account_mapper_body_read_failed' } });
  });

  it.each([
    ['whitespace in app_guid', { app_guid: 'has space', sin: syntheticIdentity.sin }],
    ['blank app_guid', { app_guid: '', sin: syntheticIdentity.sin }],
    ['formatted SIN with hyphens', { app_guid: syntheticIdentity.app_guid, sin: '900-000-001' }],
    ['invalid SIN checksum', { app_guid: syntheticIdentity.app_guid, sin: '900000002' }],
  ])('rejects %s without leaking payload values', async (_label, payload) => {
    httpClient.instrumentedFetch.mockResolvedValue(Response.json(payload));

    const call = repository.getIdentity({ accessToken });
    await expect(call).rejects.toMatchObject({ errorCode: ErrorCodes.AUTH_OIDC_CONNECTIVITY_ACCOUNT_MAPPER_INVALID, httpStatusCode: 502, meta: { reason: 'account_mapper_identity_invalid' } });
    const serialized = await call.catch((error: unknown) => inspect([error, Object.values(logger).map((fn) => fn.mock.calls)]));
    expect(serialized).not.toContain(payload.sin);
  });
});

describe('MockAccountMapperRepository', () => {
  it('returns a synthetic entity with a redacted Luhn-valid SIN', async () => {
    const repository = new MockAccountMapperRepository();

    const entity = await repository.getIdentity({ accessToken });

    expect(entity.app_guid).toBe('synthetic-account-mapper-identity');
    expect(Redacted.isRedacted(entity.sin)).toBe(true);
    expect(isValidSin(Redacted.value(entity.sin))).toBe(true);
  });
});

describe('DefaultAccountMapperService', () => {
  it('maps the repository response entity to the service DTO without unwrapping the SIN', async () => {
    const repository = mock<AccountMapperRepository>();
    repository.getIdentity.mockResolvedValue({ app_guid: syntheticIdentity.app_guid, sin: Redacted.make(syntheticIdentity.sin) });
    const service = new DefaultAccountMapperService(repository);

    const dto = await service.getIdentity({ accessToken });

    expect(repository.getIdentity).toHaveBeenCalledExactlyOnceWith({ accessToken });
    expect(dto).toEqual({ appGuid: syntheticIdentity.app_guid, sin: Redacted.make(syntheticIdentity.sin) });
    expect(Redacted.isRedacted(dto.sin)).toBe(true);
  });
});
