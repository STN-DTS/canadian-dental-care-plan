// session.id is currently an incubating OpenTelemetry convention.
import { ATTR_SESSION_ID } from '@opentelemetry/semantic-conventions/incubating';
import { Option } from 'effect';
import { inject, injectable } from 'inversify';

import type { AuthProviderConfig } from '~/.server/auth/auth-provider-config-schema';
import { usesRaoidc } from '~/.server/auth/auth-provider-config-schema';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import type { FetchFn, HttpClient } from '~/.server/http';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { Traced } from '~/.server/observability/decorator';
import { validateSession } from '~/.server/utils/raoidc-utils';
import type { Session } from '~/.server/web/session';
import { HttpStatusCodes } from '~/constants/http-status-codes';

const VALIDATE_SESSION_MAX_RETRIES = 2;
const VALIDATE_SESSION_BACKOFF_MS = 100;

/**
 * Parameters for RAOIDC session validation.
 */
export interface ValidateRaoidcSessionParams {
  /**
   * The session object to validate, containing RAOIDC tokens.
   */
  session: Session;
}

/**
 * Result of RAOIDC session validation.
 */
export type ValidateRaoidcSessionResult = { isValid: true } | { isValid: false; errorMessage: string };

/**
 * Provides functionality to validate RAOIDC sessions.
 */
export interface RaoidcSessionValidator {
  /**
   * Validates the RAOIDC session by checking the presence and validity of session tokens.
   *
   * @param params - The session object to validate.
   * @returns The result of the session validation.
   */
  validateRaoidcSession(params: ValidateRaoidcSessionParams): Promise<ValidateRaoidcSessionResult>;
}

@injectable()
export class DefaultRaoidcSessionValidator implements RaoidcSessionValidator {
  private readonly log: Logger;
  private readonly serverConfig: Pick<ServerConfig, 'HTTP_PROXY_URL'> & AuthProviderConfig;
  private readonly fetchFn: FetchFn;

  constructor(@inject(TYPES.ServerConfig) serverConfig: Pick<ServerConfig, 'HTTP_PROXY_URL'> & AuthProviderConfig, @inject(TYPES.HttpClient) httpClient: HttpClient) {
    this.log = createLogger('DefaultRaoidcSessionValidator');
    this.serverConfig = serverConfig;
    // validatesession is an idempotent GET, so brief RAOIDC outages and dropped connections are safe to retry.
    this.fetchFn = async (input, init) =>
      await httpClient.instrumentedFetch('http.client.raoidc.validate-session.gets', input, {
        ...init,
        proxyUrl: serverConfig.HTTP_PROXY_URL,
        retryOptions: {
          retries: VALIDATE_SESSION_MAX_RETRIES,
          backoffMs: VALIDATE_SESSION_BACKOFF_MS,
          retryConditions: {
            [HttpStatusCodes.INTERNAL_SERVER_ERROR]: [],
            [HttpStatusCodes.BAD_GATEWAY]: [],
            [HttpStatusCodes.SERVICE_UNAVAILABLE]: [],
            [HttpStatusCodes.GATEWAY_TIMEOUT]: [],
          },
        },
      });
  }

  @Traced()
  async validateRaoidcSession({ session }: ValidateRaoidcSessionParams): Promise<ValidateRaoidcSessionResult> {
    this.log.debug('Performing RAOIDC session validation', { [ATTR_SESSION_ID]: session.id });
    const { serverConfig } = this;

    if (!usesRaoidc(serverConfig)) {
      this.log.debug('RAOIDC is not the configured auth provider', { [ATTR_SESSION_ID]: session.id });
      return { isValid: false, errorMessage: `RAOIDC session validation failed; RAOIDC is not the configured auth provider [${session.id}]` };
    }

    const { AUTH_RAOIDC_BASE_URL, AUTH_RAOIDC_CLIENT_ID } = serverConfig;

    const idTokenOption = session.find('idToken');

    if (Option.isNone(idTokenOption)) {
      this.log.debug('ID token not found in session', { [ATTR_SESSION_ID]: session.id });
      return { isValid: false, errorMessage: `RAOIDC session validation failed; idToken not found in session [${session.id}]` };
    }

    const userInfoTokenOption = session.find('userInfoToken');

    if (Option.isNone(userInfoTokenOption)) {
      this.log.debug('User information token not found in session', { [ATTR_SESSION_ID]: session.id });
      return { isValid: false, errorMessage: `RAOIDC session validation failed; userInfoToken not found in session [${session.id}]` };
    }

    const idToken = Option.getOrThrow(idTokenOption);
    const userInfoToken = Option.getOrThrow(userInfoTokenOption);

    if (userInfoToken.mocked) {
      this.log.debug('Mocked user; skipping RAOIDC session validation', { [ATTR_SESSION_ID]: session.id });
      return { isValid: true };
    }

    // idToken.sid is the RAOIDC session id
    const sessionValid = await validateSession(AUTH_RAOIDC_BASE_URL, AUTH_RAOIDC_CLIENT_ID, idToken.sid, this.fetchFn);

    if (!sessionValid) {
      this.log.debug('RAOIDC session has expired', { [ATTR_SESSION_ID]: session.id });
      return { isValid: false, errorMessage: `RAOIDC session validation failed; session [${session.id}] has expired` };
    }

    this.log.debug('Authentication check passed for RAOIDC session', { [ATTR_SESSION_ID]: session.id });
    return { isValid: true };
  }
}
