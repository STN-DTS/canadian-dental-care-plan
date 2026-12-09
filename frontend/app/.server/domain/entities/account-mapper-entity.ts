import type { Redacted } from 'effect';

/**
 * Repository request entity for the AccountMapper `GET /api/v1/sp/userinfo` endpoint.
 */
export type AccountMapperUserInfoRequestEntity = Readonly<{
  /** Redacted Bearer access token sent in the `Authorization` header. */
  accessToken: Redacted.Redacted<string>;
  /** Optional `sso_correlation_id` sent in the `X-SSO-Correlation-Id` header. */
  ssoCorrelationId?: string;
}>;

/**
 * Wire response entity matching the AccountMapper `GET /api/v1/sp/userinfo` (`UserInfoResponse`) contract.
 */
export type AccountMapperUserInfoResponseEntity = Readonly<{
  /** Stable application GUID (`applicationGuid` in `UserInfoResponse`). */
  applicationGuid: string;
  /** Redacted 9-digit Social Insurance Number (`sin` in `UserInfoResponse`). */
  sin: Redacted.Redacted<string>;
  /** Optional user identifier (`uid` in `UserInfoResponse`), or `null` when absent. */
  uid: string | null;
}>;
