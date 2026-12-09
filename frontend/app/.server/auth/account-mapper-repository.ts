import { ATTR_ERROR_TYPE } from '@opentelemetry/semantic-conventions';
import { Redacted } from 'effect';
import { inject, injectable } from 'inversify';
import * as z from 'zod';

import type { AccountMapperRepositoryDefaultConfig } from '~/.server/auth/account-mapper-repository-default-config';
import { TYPES } from '~/.server/constants';
import type { AccountMapperUserInfoRequestEntity, AccountMapperUserInfoResponseEntity } from '~/.server/domain/entities';
import type { HttpClient } from '~/.server/http';
import { createLogger } from '~/.server/logging';
import { Traced } from '~/.server/observability/decorator';
import { createAppError } from '~/.server/utils/error-utils';
import { HttpStatusCodes } from '~/constants/http-status-codes';
import { ErrorCodes } from '~/errors/error-codes';
import { isValidSin } from '~/utils/sin-utils';

const log = createLogger('AccountMapperRepository');

const REQUEST_TIMEOUT_MS = 10_000;
const SAFE_SSO_CORRELATION_ID = /^[\x21-\x7E]{1,256}$/;
const SIN_SHAPED = /^\d{3}[-.]?\d{3}[-.]?\d{3}$/;

/**
 * Repository contract for calling the AccountMapper Service Provider API (`GET /api/v1/sp/userinfo`).
 * Only bound when `AUTH_PROVIDER=isams`.
 */
export interface AccountMapperRepository {
  /**
   * Fetches and validates the user's AccountMapper userinfo entity (`applicationGuid`, redacted `sin`, and optional `uid`).
   *
   * @param request - Request entity containing the redacted iSAMS Bearer access token.
   * @returns Validated AccountMapper wire response entity with the SIN kept redacted.
   */
  getUserInfo(request: AccountMapperUserInfoRequestEntity): Promise<AccountMapperUserInfoResponseEntity>;

  /**
   * Retrieves non-sensitive metadata describing the configured AccountMapper endpoint or mock mode.
   */
  getMetadata(): Record<string, string>;

  /**
   * Performs a reachability health check against the AccountMapper endpoint.
   *
   * @param signal - Optional abort signal from the health-check runner.
   * @throws An `AppError` if the endpoint is unreachable or returns an unexpected status.
   */
  checkHealth(signal?: AbortSignal): Promise<void>;
}

const userInfoResponseSchema = z.object({
  applicationGuid: z.string().min(1).max(256).regex(/^\S+$/),
  sin: z
    .string()
    .regex(/^\d{9}$/)
    .refine(isValidSin),
  uid: z
    .preprocess((val) => (typeof val === 'string' && val.trim() === '' ? null : val), z.string().nullable())
    .optional()
    .default(null),
});

function classifyUserInfoValidationError(payload: unknown, issues: z.core.$ZodIssue[]): string {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return 'account_mapper_userinfo_invalid';
  }

  const record = payload as Record<string, unknown>;
  const failedFields = new Set(issues.map((issue) => issue.path[0]));

  if (failedFields.has('applicationGuid')) {
    return record.applicationGuid === null || record.applicationGuid === undefined ? 'account_mapper_application_guid_missing' : 'account_mapper_application_guid_invalid';
  }

  if (failedFields.has('sin')) {
    return record.sin === null || record.sin === undefined ? 'account_mapper_sin_missing' : 'account_mapper_sin_invalid';
  }

  return 'account_mapper_userinfo_invalid';
}

@injectable()
export class DefaultAccountMapperRepository implements AccountMapperRepository {
  private readonly config: AccountMapperRepositoryDefaultConfig;
  private readonly httpClient: HttpClient;

  constructor(@inject(TYPES.AccountMapperRepositoryDefaultConfig) config: AccountMapperRepositoryDefaultConfig, @inject(TYPES.HttpClient) httpClient: HttpClient) {
    this.config = config;
    this.httpClient = httpClient;
  }

  @Traced()
  async getUserInfo({ accessToken, ssoCorrelationId }: AccountMapperUserInfoRequestEntity): Promise<AccountMapperUserInfoResponseEntity> {
    const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const headers: Record<string, string> = {
      Accept: 'application/json',
      Authorization: `Bearer ${Redacted.value(accessToken)}`,
      ...(this.config.subscriptionKey ? { 'Ocp-Apim-Subscription-Key': Redacted.value(this.config.subscriptionKey) } : {}),
      ...(ssoCorrelationId && SAFE_SSO_CORRELATION_ID.test(ssoCorrelationId) && !SIN_SHAPED.test(ssoCorrelationId) ? { 'X-SSO-Correlation-Id': ssoCorrelationId } : {}),
    };
    let response: Awaited<ReturnType<HttpClient['instrumentedFetch']>>;

    try {
      response = await this.httpClient.instrumentedFetch('http.client.account-mapper.gets', this.config.userInfoUrl, {
        method: 'GET',
        headers,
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

    const result = userInfoResponseSchema.safeParse(payload);

    if (!result.success) {
      throw invalidResponseError(classifyUserInfoValidationError(payload, result.error.issues));
    }

    return { applicationGuid: result.data.applicationGuid, sin: Redacted.make(result.data.sin), uid: result.data.uid };
  }

  getMetadata(): Record<string, string> {
    return {
      baseUri: this.config.baseUri.href,
      userInfoUrl: this.config.userInfoUrl,
    };
  }

  @Traced()
  async checkHealth(signal?: AbortSignal): Promise<void> {
    const timeoutSignal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...(this.config.subscriptionKey ? { 'Ocp-Apim-Subscription-Key': Redacted.value(this.config.subscriptionKey) } : {}),
    };
    let response: Awaited<ReturnType<HttpClient['instrumentedFetch']>>;

    try {
      response = await this.httpClient.instrumentedFetch('http.client.account-mapper.health.gets', this.config.userInfoUrl, {
        method: 'GET',
        headers,
        proxyUrl: this.config.httpProxyUrl,
        redirect: 'error',
        retryOptions: { retries: 0, retryConditions: {} },
        expectedStatuses: [HttpStatusCodes.UNAUTHORIZED],
        signal: requestSignal,
      });
    } catch {
      throw fetchError(timeoutSignal.aborted ? 'account_mapper_health_timeout' : 'account_mapper_health_failed');
    }

    await response.body?.cancel().catch(() => {});

    // Unauthenticated probe against /api/v1/sp/userinfo expects 401 (or 200 if an upstream health route is configured).
    if (response.status !== HttpStatusCodes.UNAUTHORIZED && response.status !== HttpStatusCodes.OK) {
      throw fetchError(`account_mapper_health_http_${response.status}`);
    }
  }
}

@injectable()
export class MockAccountMapperRepository implements AccountMapperRepository {
  @Traced()
  async getUserInfo(_request: AccountMapperUserInfoRequestEntity): Promise<AccountMapperUserInfoResponseEntity> {
    return await Promise.resolve({
      applicationGuid: 'synthetic-account-mapper-guid',
      sin: Redacted.make('900000001'),
      uid: 'synthetic-account-mapper-uid',
    });
  }

  getMetadata(): Record<string, string> {
    return {
      mockEnabled: 'true',
    };
  }

  async checkHealth(): Promise<void> {
    return await Promise.resolve();
  }
}

function fetchError(reason: string) {
  log.debug('iSAMS AccountMapper request failed', { [ATTR_ERROR_TYPE]: reason });
  return createAppError('iSAMS AccountMapper request failed.', ErrorCodes.AUTH_OIDC_CONNECTIVITY_ACCOUNT_MAPPER_FETCH_FAILED, { httpStatusCode: HttpStatusCodes.BAD_GATEWAY, meta: { reason } });
}

function invalidResponseError(reason: string) {
  log.warn('iSAMS AccountMapper response is invalid', { [ATTR_ERROR_TYPE]: reason });
  return createAppError('iSAMS AccountMapper response is invalid.', ErrorCodes.AUTH_OIDC_CONNECTIVITY_ACCOUNT_MAPPER_INVALID, { httpStatusCode: HttpStatusCodes.BAD_GATEWAY, meta: { reason } });
}
