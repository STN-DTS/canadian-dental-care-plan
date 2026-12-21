import { ATTR_ERROR_TYPE } from '@opentelemetry/semantic-conventions';
// session.id is currently an incubating OpenTelemetry convention.
import { ATTR_SESSION_ID } from '@opentelemetry/semantic-conventions/incubating';
import { Option } from 'effect';
import { inject, injectable } from 'inversify';

import { areAuthSessionTokensExpired, isAuthSessionCeilingReached } from '~/.server/auth/auth-session-lifecycle';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { Traced } from '~/.server/observability/decorator';
import type { Session } from '~/.server/web/session';
import type { AuthSessionValidator, ValidateAuthSessionParams, ValidateAuthSessionResult } from '~/.server/web/validators/auth-session-validator';

type OidcSessionValidator_ServerConfig = Pick<ServerConfig, 'AUTH_PROVIDER'>;

/**
 * Validates authenticated standard OIDC application sessions (such as iSAMS or future OIDC providers)
 * using the 3-tier lifecycle model: Tier 1 sliding idle TTL is enforced atomically by Express `rolling: true`
 * + Redis `store.touch()` (`EXPIRE`) without mutating the session blob on GETs, while this validator enforces
 * Tier 2 stored ID token expiry and Tier 3 immutable session ceiling.
 */
@injectable()
export class OidcSessionValidator implements AuthSessionValidator {
  private readonly log: Logger;
  private readonly serverConfig: OidcSessionValidator_ServerConfig;

  constructor(@inject(TYPES.ServerConfig) serverConfig: OidcSessionValidator_ServerConfig) {
    this.log = createLogger('OidcSessionValidator');
    this.serverConfig = serverConfig;
  }

  @Traced()
  async validateAuthSession({ session }: ValidateAuthSessionParams): Promise<ValidateAuthSessionResult> {
    this.log.debug('Performing OIDC 3-tier session validation', { [ATTR_SESSION_ID]: session.id });

    if (this.serverConfig.AUTH_PROVIDER === 'raoidc') {
      this.log.debug('RAOIDC uses its own session validator');
      return { isValid: false, errorMessage: 'OIDC 3-tier session validation failed; RAOIDC is configured as the auth provider' };
    }

    const idTokenOption = session.find('idToken');

    if (Option.isNone(idTokenOption)) {
      this.log.debug('ID token not found in session', { [ATTR_SESSION_ID]: session.id });
      return { isValid: false, errorMessage: `OIDC session validation failed; idToken not found in session [${session.id}]` };
    }

    const userInfoTokenOption = session.find('userInfoToken');

    if (Option.isNone(userInfoTokenOption)) {
      return await this.invalidateSession({
        session,
        logMessage: 'User information token not found in session; destroying stale session',
        errorDetail: `userInfoToken not found in session [${session.id}]`,
      });
    }

    const idToken = idTokenOption.value;
    const userInfoToken = userInfoTokenOption.value;

    if (userInfoToken.mocked) {
      this.log.debug('Mocked user; skipping OIDC session validation', { [ATTR_SESSION_ID]: session.id });
      return { isValid: true };
    }

    if (idToken.sub !== userInfoToken.sub || !userInfoToken.sin) {
      return await this.invalidateSession({
        session,
        logMessage: 'OIDC session identity is incomplete or mismatched; destroying session',
        errorDetail: `session [${session.id}] identity is invalid`,
      });
    }

    const accessTokenOption = session.find('accessToken');

    if (Option.isNone(accessTokenOption) || !accessTokenOption.value) {
      return await this.invalidateSession({
        session,
        logMessage: 'Access token not found in OIDC session; destroying session',
        errorDetail: `accessToken not found in session [${session.id}]`,
      });
    }

    const nowMs = Temporal.Now.instant().epochMilliseconds;

    if (areAuthSessionTokensExpired({ session, nowMs })) {
      return await this.invalidateSession({
        session,
        logMessage: 'OIDC session ID token has expired; destroying session',
        errorDetail: `session [${session.id}] token has expired`,
      });
    }

    if (isAuthSessionCeilingReached({ session, nowMs })) {
      return await this.invalidateSession({
        session,
        logMessage: 'OIDC session absolute ceiling reached; destroying session',
        errorDetail: `session [${session.id}] reached absolute lifetime ceiling`,
      });
    }

    this.log.debug('Authentication check passed for OIDC session', { [ATTR_SESSION_ID]: session.id });
    return { isValid: true };
  }

  private async invalidateSession({ session, logMessage, errorDetail }: { readonly session: Session; readonly logMessage: string; readonly errorDetail: string }): Promise<ValidateAuthSessionResult> {
    this.log.debug(logMessage, { [ATTR_SESSION_ID]: session.id });
    await this.destroySessionSafely(session);
    return { isValid: false, errorMessage: `OIDC session validation failed; ${errorDetail}` };
  }

  private async destroySessionSafely(session: Session): Promise<void> {
    const sessionId = session.id;

    try {
      await session.destroy();
    } catch {
      this.log.warn('Failed to destroy expired or invalid OIDC session', {
        [ATTR_ERROR_TYPE]: 'oidc_session_destroy_failed',
        [ATTR_SESSION_ID]: sessionId,
      });
    }
  }
}
