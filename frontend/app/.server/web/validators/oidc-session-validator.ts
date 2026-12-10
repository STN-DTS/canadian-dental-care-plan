// session.id is currently an incubating OpenTelemetry convention.
import { ATTR_SESSION_ID } from '@opentelemetry/semantic-conventions/incubating';
import { Option } from 'effect';
import { inject, injectable, optional } from 'inversify';

import type { AuthSessionIndex } from '~/.server/auth/auth-session-index';
import { AUTH_SESSION_INDEX_TOUCH_INTERVAL_MS, areAuthSessionTokensExpired, isAuthSessionCeilingReached, isAuthSessionIdleExpired, shouldRefreshAuthActivity, touchAuthSessionIndexSafely } from '~/.server/auth/auth-session-lifecycle';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { Traced } from '~/.server/observability/decorator';
import type { AuthSessionValidator, ValidateAuthSessionParams, ValidateAuthSessionResult } from '~/.server/web/validators/auth-session-validator';

type OidcSessionValidator_ServerConfig = Pick<ServerConfig, 'AUTH_PROVIDER' | 'SESSION_EXPIRES_SECONDS'>;

/**
 * Validates authenticated standard OIDC application sessions (such as iSAMS or future OIDC providers)
 * using the 3-tier lifecycle model (idle activity timeout, stored token expiry, and immutable ceiling).
 */
@injectable()
export class OidcSessionValidator implements AuthSessionValidator {
  private readonly log: Logger;
  private readonly serverConfig: OidcSessionValidator_ServerConfig;
  private readonly authSessionIndex?: AuthSessionIndex;

  constructor(@inject(TYPES.ServerConfig) serverConfig: OidcSessionValidator_ServerConfig, @inject(TYPES.AuthSessionIndex) @optional() authSessionIndex?: AuthSessionIndex) {
    this.log = createLogger('OidcSessionValidator');
    this.serverConfig = serverConfig;
    this.authSessionIndex = authSessionIndex;
  }

  @Traced()
  async validateAuthSession({ session }: ValidateAuthSessionParams): Promise<ValidateAuthSessionResult> {
    this.log.debug('Performing OIDC 3-tier session validation', { [ATTR_SESSION_ID]: session.id });

    if (this.serverConfig.AUTH_PROVIDER === 'raoidc') {
      this.log.debug('RAOIDC uses its own session validator');
      return await Promise.resolve({ isValid: false, errorMessage: 'OIDC 3-tier session validation failed; RAOIDC is configured as the auth provider' });
    }

    const idTokenOption = session.find('idToken');

    if (Option.isNone(idTokenOption)) {
      this.log.debug('ID token not found in session', { [ATTR_SESSION_ID]: session.id });
      return { isValid: false, errorMessage: `OIDC session validation failed; idToken not found in session [${session.id}]` };
    }

    const userInfoTokenOption = session.find('userInfoToken');

    if (Option.isNone(userInfoTokenOption)) {
      this.log.debug('User information token not found in session', { [ATTR_SESSION_ID]: session.id });
      return { isValid: false, errorMessage: `OIDC session validation failed; userInfoToken not found in session [${session.id}]` };
    }

    const idToken = idTokenOption.value;
    const userInfoToken = userInfoTokenOption.value;

    if (userInfoToken.mocked) {
      this.log.debug('Mocked user; skipping OIDC session validation', { [ATTR_SESSION_ID]: session.id });
      return { isValid: true };
    }

    if (idToken.sub !== userInfoToken.sub || !userInfoToken.sin) {
      this.log.debug('OIDC session identity is incomplete or mismatched', { [ATTR_SESSION_ID]: session.id });
      return { isValid: false, errorMessage: `OIDC session validation failed; session [${session.id}] identity is invalid` };
    }

    const accessTokenOption = session.find('accessToken');

    if (Option.isNone(accessTokenOption) || !accessTokenOption.value) {
      this.log.debug('Access token not found in OIDC session', { [ATTR_SESSION_ID]: session.id });
      return { isValid: false, errorMessage: `OIDC session validation failed; accessToken not found in session [${session.id}]` };
    }

    const nowMs = Temporal.Now.instant().epochMilliseconds;
    const idleTimeoutMs = this.serverConfig.SESSION_EXPIRES_SECONDS * 1000;

    if (isAuthSessionIdleExpired(session, nowMs, idleTimeoutMs)) {
      this.log.debug('OIDC session idle timeout exceeded', { [ATTR_SESSION_ID]: session.id });
      return { isValid: false, errorMessage: `OIDC session validation failed; session [${session.id}] exceeded idle timeout` };
    }

    if (areAuthSessionTokensExpired(session, nowMs)) {
      this.log.debug('OIDC session token has expired', { [ATTR_SESSION_ID]: session.id });
      return { isValid: false, errorMessage: `OIDC session validation failed; session [${session.id}] token has expired` };
    }

    if (isAuthSessionCeilingReached(session, nowMs)) {
      this.log.debug('OIDC session absolute ceiling reached', { [ATTR_SESSION_ID]: session.id });
      return { isValid: false, errorMessage: `OIDC session validation failed; session [${session.id}] reached absolute lifetime ceiling` };
    }

    if (shouldRefreshAuthActivity(session, nowMs, idleTimeoutMs)) {
      session.set('authLastActivityAt', nowMs);
    }

    await touchAuthSessionIndexSafely({
      authSessionIndex: this.authSessionIndex,
      session,
      idToken,
      nowMs,
      log: this.log,
      throttleMs: AUTH_SESSION_INDEX_TOUCH_INTERVAL_MS,
    });

    this.log.debug('Authentication check passed for OIDC session', { [ATTR_SESSION_ID]: session.id });
    return { isValid: true };
  }
}
