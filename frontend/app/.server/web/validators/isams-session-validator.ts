// session.id is currently an incubating OpenTelemetry convention.
import { ATTR_ERROR_TYPE } from '@opentelemetry/semantic-conventions';
import { ATTR_SESSION_ID } from '@opentelemetry/semantic-conventions/incubating';
import { Option } from 'effect';
import { inject, injectable } from 'inversify';

import type { AuthProviderConfig } from '~/.server/auth/auth-provider-config-schema';
import type { AuthSessionIndex } from '~/.server/auth/auth-session-index';
import { TYPES } from '~/.server/constants';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { Traced } from '~/.server/observability/decorator';
import type { AuthSessionValidator, ValidateAuthSessionParams, ValidateAuthSessionResult } from '~/.server/web/validators/auth-session-validator';

const SESSION_INDEX_TOUCH_INTERVAL_MS = 15 * 60 * 1000;

/**
 * Validates authenticated iSAMS application sessions stored in server-side session storage.
 * Only bound when `AUTH_PROVIDER=isams`.
 */
@injectable()
export class IsamsSessionValidator implements AuthSessionValidator {
  private readonly log: Logger;
  private readonly serverConfig: Pick<AuthProviderConfig, 'AUTH_PROVIDER'>;
  private readonly authSessionIndex: AuthSessionIndex;

  constructor(@inject(TYPES.ServerConfig) serverConfig: Pick<AuthProviderConfig, 'AUTH_PROVIDER'>, @inject(TYPES.AuthSessionIndex) authSessionIndex: AuthSessionIndex) {
    this.log = createLogger('IsamsSessionValidator');
    this.serverConfig = serverConfig;
    this.authSessionIndex = authSessionIndex;
  }

  @Traced()
  async validateAuthSession({ session }: ValidateAuthSessionParams): Promise<ValidateAuthSessionResult> {
    this.log.debug('Performing iSAMS session validation', { [ATTR_SESSION_ID]: session.id });

    if (this.serverConfig.AUTH_PROVIDER !== 'isams') {
      this.log.debug('iSAMS is not the configured auth provider');
      return await Promise.resolve({ isValid: false, errorMessage: 'iSAMS session validation failed; iSAMS is not the configured auth provider' });
    }

    const idTokenOption = session.find('idToken');

    if (Option.isNone(idTokenOption)) {
      this.log.debug('ID token not found in session', { [ATTR_SESSION_ID]: session.id });
      return { isValid: false, errorMessage: `iSAMS session validation failed; idToken not found in session [${session.id}]` };
    }

    const userInfoTokenOption = session.find('userInfoToken');

    if (Option.isNone(userInfoTokenOption)) {
      this.log.debug('User information token not found in session', { [ATTR_SESSION_ID]: session.id });
      return { isValid: false, errorMessage: `iSAMS session validation failed; userInfoToken not found in session [${session.id}]` };
    }

    const idToken = idTokenOption.value;
    const userInfoToken = userInfoTokenOption.value;

    if (userInfoToken.mocked) {
      this.log.debug('Mocked user; skipping iSAMS session validation', { [ATTR_SESSION_ID]: session.id });
      return { isValid: true };
    }

    if (idToken.sub !== userInfoToken.sub || !userInfoToken.sin) {
      this.log.debug('iSAMS session identity is incomplete or mismatched', { [ATTR_SESSION_ID]: session.id });
      return { isValid: false, errorMessage: `iSAMS session validation failed; session [${session.id}] identity is invalid` };
    }

    const accessTokenOption = session.find('accessToken');

    if (Option.isNone(accessTokenOption) || !accessTokenOption.value) {
      this.log.debug('Access token not found in iSAMS session', { [ATTR_SESSION_ID]: session.id });
      return { isValid: false, errorMessage: `iSAMS session validation failed; accessToken not found in session [${session.id}]` };
    }

    const accessTokenExpiresAtOption = session.find('accessTokenExpiresAt');

    const nowMs = Temporal.Now.instant().epochMilliseconds;

    if (Option.isSome(accessTokenExpiresAtOption) && nowMs >= accessTokenExpiresAtOption.value) {
      this.log.debug('iSAMS access token has expired', { [ATTR_SESSION_ID]: session.id });
      return { isValid: false, errorMessage: `iSAMS session validation failed; session [${session.id}] access token has expired` };
    }

    const lastTouchedAt = Option.getOrElse(session.find('authSessionIndexTouchedAt'), () => 0);

    if (nowMs - lastTouchedAt >= SESSION_INDEX_TOUCH_INTERVAL_MS) {
      try {
        await this.authSessionIndex.touchSession({
          sessionId: session.id,
          sub: idToken.sub,
          ...(idToken.sid ? { sid: idToken.sid } : {}),
        });
        session.set('authSessionIndexTouchedAt', nowMs);
      } catch {
        this.log.warn('Failed to refresh back-channel logout index TTL during session validation', {
          [ATTR_ERROR_TYPE]: 'auth_session_index_touch_failed',
          [ATTR_SESSION_ID]: session.id,
        });
      }
    }

    this.log.debug('Authentication check passed for iSAMS session', { [ATTR_SESSION_ID]: session.id });
    return { isValid: true };
  }
}
