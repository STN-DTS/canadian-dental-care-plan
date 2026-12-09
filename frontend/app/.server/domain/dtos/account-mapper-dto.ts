import type { Option, Redacted } from 'effect';

/**
 * Request DTO for resolving an iSAMS user's AccountMapper userinfo.
 */
export type AccountMapperUserInfoRequestDto = Readonly<{
  /** Redacted Bearer access token issued by iSAMS for the signed-in user. */
  accessToken: Redacted.Redacted<string>;
  /** Optional `sso_correlation_id` propagated to AccountMapper via `X-SSO-Correlation-Id`. */
  ssoCorrelationId?: string;
}>;

/**
 * Service-layer response DTO resolved by AccountMapper for an authenticated iSAMS user.
 */
export type AccountMapperUserInfoResponseDto = Readonly<{
  /** Stable person-level application GUID returned by AccountMapper. */
  applicationGuid: string;
  /** Redacted 9-digit Social Insurance Number (Luhn-validated at the repository boundary). */
  sin: Redacted.Redacted<string>;
  /** Optional legacy/upstream user identifier (`uid`) returned by AccountMapper. */
  uid: Option.Option<string>;
}>;
