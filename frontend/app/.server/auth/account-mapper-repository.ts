import { ATTR_ERROR_TYPE } from '@opentelemetry/semantic-conventions';
import { Redacted } from 'effect';
import { inject, injectable } from 'inversify';
import * as z from 'zod';

import type { OpenIdServiceConfig } from '~/.server/auth/openid-service-config';
import { TYPES } from '~/.server/constants';
import type { HttpClient } from '~/.server/http';
import { createLogger } from '~/.server/logging';
import { Traced } from '~/.server/observability/decorator';
import { createAppError } from '~/.server/utils/error-utils';
import { HttpStatusCodes } from '~/constants/http-status-codes';
import { ErrorCodes } from '~/errors/error-codes';
import { isValidSin } from '~/utils/sin-utils';

const log = createLogger('AccountMapperRepository');

const ACCOUNT_MAPPER_IDENTITY_PATHNAME = '/api/v1/account-mapper/identity';
const REQUEST_TIMEOUT_MS = 10_000;

export interface AccountMapperIdentityRequestEntity {
  readonly accessToken: Redacted.Redacted<string>;
}

export interface AccountMapperIdentityResponseEntity {
  readonly app_guid: string;
  readonly sin: Redacted.Redacted<string>;
}

export interface AccountMapperRepository {
  getIdentity(request: AccountMapperIdentityRequestEntity): Promise<AccountMapperIdentityResponseEntity>;
}

// Provisional Test wire shape; replace here when the upstream spec is available.
const identityResponseSchema = z.object({
  app_guid: z.string().min(1).max(256).regex(/^\S+$/),
  sin: z
    .string()
    .regex(/^\d{9}$/)
    .refine(isValidSin),
});

@injectable()
export class DefaultAccountMapperRepository implements AccountMapperRepository {
  private readonly config: OpenIdServiceConfig;
  private readonly httpClient: HttpClient;

  constructor(@inject(TYPES.OpenIdServiceConfig) config: OpenIdServiceConfig, @inject(TYPES.HttpClient) httpClient: HttpClient) {
    this.config = config;
    this.httpClient = httpClient;
  }

  @Traced()
  async getIdentity({ accessToken }: AccountMapperIdentityRequestEntity): Promise<AccountMapperIdentityResponseEntity> {
    const url = new URL(ACCOUNT_MAPPER_IDENTITY_PATHNAME, this.config.issuer);
    const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    let response: Awaited<ReturnType<HttpClient['instrumentedFetch']>>;

    try {
      response = await this.httpClient.instrumentedFetch('http.client.account-mapper.gets', url, {
        method: 'GET',
        headers: { Accept: 'application/json', Authorization: `Bearer ${Redacted.value(accessToken)}` },
        proxyUrl: this.config.httpProxyUrl,
        redirect: 'error',
        retryOptions: { retries: 0, retryConditions: {} },
        signal,
      });
    } catch {
      throw fetchError(signal.aborted ? 'account_mapper_request_timeout' : 'account_mapper_request_failed');
    }

    if (response.status !== HttpStatusCodes.OK) {
      await response.body?.cancel().catch(() => {});
      throw fetchError(`account_mapper_http_${response.status}`);
    }

    if (response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
      await response.body?.cancel().catch(() => {});
      throw invalidResponseError('account_mapper_content_type_invalid');
    }

    let payload: unknown;

    try {
      payload = await response.json();
    } catch (error) {
      if (error instanceof SyntaxError) {
        throw invalidResponseError('account_mapper_invalid_json');
      }

      throw fetchError(signal.aborted ? 'account_mapper_request_timeout' : 'account_mapper_body_read_failed');
    }

    const result = identityResponseSchema.safeParse(payload);

    if (!result.success) {
      throw invalidResponseError('account_mapper_identity_invalid');
    }

    return { app_guid: result.data.app_guid, sin: Redacted.make(result.data.sin) };
  }
}

@injectable()
export class MockAccountMapperRepository implements AccountMapperRepository {
  @Traced()
  async getIdentity(_request: AccountMapperIdentityRequestEntity): Promise<AccountMapperIdentityResponseEntity> {
    return await Promise.resolve({ app_guid: 'synthetic-account-mapper-identity', sin: Redacted.make('900000001') });
  }
}

function fetchError(reason: string) {
  log.debug('iSAMS AccountMapper request failed', { [ATTR_ERROR_TYPE]: reason });
  return createAppError('iSAMS AccountMapper request failed.', ErrorCodes.AUTH_OIDC_CONNECTIVITY_ACCOUNT_MAPPER_FETCH_FAILED, { httpStatusCode: HttpStatusCodes.BAD_GATEWAY, meta: { reason } });
}

function invalidResponseError(reason: string) {
  log.debug('iSAMS AccountMapper response is invalid', { [ATTR_ERROR_TYPE]: reason });
  return createAppError('iSAMS AccountMapper response is invalid.', ErrorCodes.AUTH_OIDC_CONNECTIVITY_ACCOUNT_MAPPER_INVALID, { httpStatusCode: HttpStatusCodes.BAD_GATEWAY, meta: { reason } });
}
