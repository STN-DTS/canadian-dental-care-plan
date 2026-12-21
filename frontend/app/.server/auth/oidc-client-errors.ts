import { ATTR_ERROR_TYPE, ERROR_TYPE_VALUE_OTHER } from '@opentelemetry/semantic-conventions';
import { errors as joseErrors } from 'jose';
import { AuthorizationResponseError, ClientError, ResponseBodyError } from 'openid-client';
import type { CustomFetch } from 'openid-client';

import type { HttpClient } from '~/.server/http/http-client';
import type { Logger } from '~/.server/logging';
import { createAppError } from '~/.server/utils/error-utils';
import { HttpStatusCodes } from '~/constants/http-status-codes';
import type { HttpStatusCode } from '~/constants/http-status-codes';
import { isAppError } from '~/errors/app-error';
import type { AppError } from '~/errors/app-error';
import { ErrorCodes } from '~/errors/error-codes';
import type { ErrorCode } from '~/errors/error-codes';

/** Error codes an OAuth/OIDC provider can return at the callback or token endpoint (RFC 6749 sections 4.1.2.1 and 5.2, OIDC Core 3.1.2.6). */
export const OAUTH_ERROR_CODES: ReadonlySet<string> = new Set([
  'access_denied',
  'account_selection_required',
  'consent_required',
  'interaction_required',
  'invalid_client',
  'invalid_grant',
  'invalid_request',
  'invalid_scope',
  'login_required',
  'server_error',
  'temporarily_unavailable',
  'unauthorized_client',
  'unsupported_grant_type',
  'unsupported_response_type',
]);

/** Allowlisted RFC 6750 Bearer error codes from `WWW-Authenticate` headers on `/oauth2/userinfo`. */
const BEARER_ERROR_CODES = new Set(['invalid_request', 'invalid_token', 'insufficient_scope']);
const BOUNDED_REASON = /^[A-Za-z0-9_]+$/;
const JOSE_ERROR_CODE = /^ERR_(?:JOSE|JWE|JWS|JWT|JWKS?)_[A-Z0-9_]+$/;
const UNDICI_TIMEOUT_CODES = new Set(['UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']);

/** Library failures meaning the token response, including the ID token signature and claims, failed validation. */
const VALIDATION_ERROR_CODES = new Set(['OAUTH_INVALID_RESPONSE', 'OAUTH_JSON_ATTRIBUTE_COMPARISON_FAILED', 'OAUTH_JWT_CLAIM_COMPARISON_FAILED', 'OAUTH_JWT_TIMESTAMP_CHECK_FAILED', 'OAUTH_KEY_SELECTION_FAILED', 'OAUTH_PARSE_ERROR']);

export type JoseErrorCode = `ERR_${'JOSE' | 'JWE' | 'JWS' | 'JWT' | 'JWK' | 'JWKS'}_${string}`;

/**
 * Builds an `openid-client` {@link CustomFetch} adapter backed by CDCP's instrumented {@link HttpClient}.
 * Refuses redirects and disables retries so authorization codes and single-use client assertions are only sent once.
 */
export function createOidcCustomFetch(httpClient: HttpClient, proxyUrl?: string, metricPrefix = 'http.client.oidc-connectivity'): CustomFetch {
  return async (url, options) => {
    const response = await httpClient.instrumentedFetch(`${metricPrefix}.${options.method === 'GET' ? 'gets' : 'posts'}`, url, {
      ...options,
      proxyUrl,
      redirect: 'error',
      retryOptions: { retries: 0, retryConditions: {} },
    });

    return new globalThis.Response(await response.arrayBuffer(), { status: response.status, statusText: response.statusText, headers: [...response.headers] });
  };
}

/** Validates that an OIDC endpoint URL uses HTTPS with no embedded credentials or fragment. */
export function isHttpsEndpoint(value: unknown): value is string {
  if (typeof value !== 'string' || value.includes('#') || !URL.canParse(value)) {
    return false;
  }

  const url = new URL(value);
  return url.protocol === 'https:' && url.username === '' && url.password === '' && url.hash === '';
}

/** Extracts an allowlisted RFC 6750 Bearer error code from `WWW-Authenticate`, ignoring descriptions and arbitrary text. */
export function parseBearerError(header: string | null): string | undefined {
  const match = header ? /\berror=(?:"([^"]+)"|([!#$%&'*+\-.^_`|~0-9A-Za-z]+))/i.exec(header) : null;
  const code = match?.[1] ?? match?.[2];
  return code && BEARER_ERROR_CODES.has(code) ? code : undefined;
}

/** Walks `cause` because `DefaultHttpClient` wraps fetch rejections in an `AppError` carrying the timeout cause. */
export function isTimeoutError(error: unknown): boolean {
  const visited = new Set<unknown>();

  for (let current = error; current instanceof Error && !visited.has(current); current = current.cause) {
    visited.add(current);
    const code = 'code' in current ? current.code : undefined;

    if (current.name === 'TimeoutError' || current.name === 'AbortError' || (typeof code === 'string' && UNDICI_TIMEOUT_CODES.has(code))) {
      return true;
    }
  }

  return false;
}

/** Only allowlisted OAuth codes are logged; provider descriptions and URIs can carry arbitrary text. */
export function oauthErrorType(code: unknown): string {
  return typeof code === 'string' && OAUTH_ERROR_CODES.has(code) ? code : ERROR_TYPE_VALUE_OTHER;
}

/**
 * `openid-client` and `oauth4webapi` error codes are library constants, so they are safe to log;
 * messages and causes are not. Some failures (such as missing server metadata) come straight from
 * `oauth4webapi` rather than as a `ClientError`.
 */
export function libraryErrorType(error: unknown): string {
  if (error instanceof ClientError && typeof error.code === 'string') {
    return error.code;
  }

  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  return typeof code === 'string' && /^OAUTH_[A-Z_]+$/.test(code) ? code : ERROR_TYPE_VALUE_OTHER;
}

/** Extracts a bounded `jose` library error code (`ERR_*`), falling back to `'other'`. */
export function joseErrorType(error: unknown): JoseErrorCode | typeof ERROR_TYPE_VALUE_OTHER {
  if (error instanceof joseErrors.JOSEError && JOSE_ERROR_CODE.test(error.code)) {
    return error.code as JoseErrorCode;
  }

  return ERROR_TYPE_VALUE_OTHER;
}

/** Extracts a bounded `meta.reason` identifier from an `AppError`, or returns `fallback`. */
export function appErrorReason(error: unknown, fallback: string = ERROR_TYPE_VALUE_OTHER): string {
  return isAppError(error) && typeof error.meta?.reason === 'string' && BOUNDED_REASON.test(error.meta.reason) ? error.meta.reason : fallback;
}

/**
 * Creates an OIDC connectivity `AppError` carrying a bounded failure reason in `meta.reason`
 * (fixed string, allowlisted OAuth code, or library error code — never provider text).
 */
export function oidcConnectivityError(log: Logger, message: string, errorCode: ErrorCode, httpStatusCode: HttpStatusCode, reason: string): AppError {
  log.debug('OIDC connectivity check failed', { [ATTR_ERROR_TYPE]: reason });
  return createAppError(message, errorCode, { httpStatusCode, meta: { reason } });
}

export function oidcDiscoveryError(log: Logger, reason: string): AppError {
  return oidcConnectivityError(log, 'OIDC discovery failed.', ErrorCodes.AUTH_OIDC_CONNECTIVITY_DISCOVERY_FAILED, HttpStatusCodes.BAD_GATEWAY, reason);
}

export function oidcCallbackInvalidError(log: Logger, reason: string): AppError {
  return oidcConnectivityError(log, 'OIDC callback is invalid.', ErrorCodes.AUTH_OIDC_CONNECTIVITY_CALLBACK_INVALID, HttpStatusCodes.BAD_REQUEST, reason);
}

export function oidcProviderError(log: Logger, code: unknown): AppError {
  return oidcConnectivityError(log, 'OIDC provider returned an error.', ErrorCodes.AUTH_OIDC_CONNECTIVITY_PROVIDER_ERROR, HttpStatusCodes.BAD_REQUEST, oauthErrorType(code));
}

export function oidcTokenResponseInvalidError(log: Logger, reason: string): AppError {
  return oidcConnectivityError(log, 'OIDC token response is invalid.', ErrorCodes.AUTH_OIDC_CONNECTIVITY_TOKEN_RESPONSE_INVALID, HttpStatusCodes.BAD_GATEWAY, reason);
}

export function oidcUserInfoFetchError(log: Logger, reason: string): AppError {
  return oidcConnectivityError(log, 'OIDC UserInfo request failed.', ErrorCodes.AUTH_OIDC_CONNECTIVITY_USERINFO_FETCH_FAILED, HttpStatusCodes.BAD_GATEWAY, reason);
}

export function oidcUserInfoInvalidError(log: Logger, reason: string): AppError {
  return oidcConnectivityError(log, 'OIDC UserInfo response is invalid.', ErrorCodes.AUTH_OIDC_CONNECTIVITY_USERINFO_INVALID, HttpStatusCodes.BAD_GATEWAY, reason);
}

/** Returns true when an `openid-client` error indicates token or ID-token cryptographic/claim validation failed. */
export function isOidcTokenValidationError(error: unknown): boolean {
  return error instanceof ClientError && VALIDATION_ERROR_CODES.has(error.code ?? '');
}

/**
 * Classifies a failed `authorizationCodeGrant` exchange without exposing tokens, codes, or provider text.
 */
export function classifyOidcTokenRequestError(log: Logger, error: unknown): AppError {
  if (error instanceof ResponseBodyError) {
    return oidcConnectivityError(log, 'OIDC token exchange failed.', ErrorCodes.AUTH_OIDC_CONNECTIVITY_TOKEN_EXCHANGE_FAILED, HttpStatusCodes.BAD_GATEWAY, oauthErrorType(error.error));
  }

  if (error instanceof AuthorizationResponseError) {
    return oidcProviderError(log, error.error);
  }

  if (isOidcTokenValidationError(error)) {
    return oidcTokenResponseInvalidError(log, libraryErrorType(error));
  }

  return oidcConnectivityError(log, 'OIDC token exchange failed.', ErrorCodes.AUTH_OIDC_CONNECTIVITY_TOKEN_EXCHANGE_FAILED, HttpStatusCodes.BAD_GATEWAY, libraryErrorType(error));
}
