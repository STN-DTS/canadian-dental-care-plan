// session.id is currently an incubating OpenTelemetry convention.
import { ATTR_ERROR_TYPE } from '@opentelemetry/semantic-conventions';
import { ATTR_SESSION_ID } from '@opentelemetry/semantic-conventions/incubating';
import { Option } from 'effect';
import { inject, injectable } from 'inversify';

import type { AuthSessionIndex } from '~/.server/auth/auth-session-index';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { Traced } from '~/.server/observability/decorator';
import type { AuthSessionValidator, ValidateAuthSessionParams, ValidateAuthSessionResult } from '~/.server/web/validators/auth-session-validator';

const SESSION_INDEX_TOUCH_INTERVAL_MS = 15 * 60 * 1000;
const ACTIVITY_UPDATE_INTERVAL_MS = 60 * 1000;

type IsamsSessionValidator_ServerConfig = Pick<ServerConfig, 'AUTH_PROVIDER' | 'SESSION_EXPIRES_SECONDS'>;

/**
 * Validates authenticated iSAMS application sessions using the 3-tier lifecycle model
 * (idle activity timeout, stored token expiry, and immutable absolute ceiling).
 * Only bound when `AUTH_PROVIDER=isams`.
 */
@injectable()
export class IsamsSessionValidator implements AuthSessionValidator {
  private readonly log: Logger;
  private readonly serverConfig: IsamsSessionValidator_ServerConfig;
  private readonly authSessionIndex: AuthSessionIndex;

  constructor(@inject(TYPES.ServerConfig) serverConfig: IsamsSessionValidator_ServerConfig, @inject(TYPES.AuthSessionIndex) authSessionIndex: AuthSessionIndex) {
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

    // Tier 1: idle activity timeout (`SESSION_EXPIRES_SECONDS`).
    const lastActivityAtOption = session.find('authLastActivityAt');

    if (Option.isSome(lastActivityAtOption) && nowMs - lastActivityAtOption.value > this.serverConfig.SESSION_EXPIRES_SECONDS * 1000) {
      this.log.debug('iSAMS session idle timeout exceeded', { [ATTR_SESSION_ID]: session.id });
      return { isValid: false, errorMessage: `iSAMS session validation failed; session [${session.id}] exceeded idle timeout` };
    }

    // Tier 2: stored token expiration (`id_token` exp and `access_token` exp).
    const idTokenExpiresAtOption = session.find('idTokenExpiresAt');

    if (Option.isSome(idTokenExpiresAtOption) && nowMs >= idTokenExpiresAtOption.value) {
      this.log.debug('iSAMS ID token has expired', { [ATTR_SESSION_ID]: session.id });
      return { isValid: false, errorMessage: `iSAMS session validation failed; session [${session.id}] ID token has expired` };
    }

    if (Option.isSome(accessTokenExpiresAtOption) && nowMs >= accessTokenExpiresAtOption.value) {
      this.log.debug('iSAMS access token has expired', { [ATTR_SESSION_ID]: session.id });
      return { isValid: false, errorMessage: `iSAMS session validation failed; session [${session.id}] access token has expired` };
    }

    // Tier 3: immutable absolute session ceiling (`min(login + maxLifetime, initial id_token exp)`).
    const ceilingAtOption = session.find('authCeilingAt');

    if (Option.isSome(ceilingAtOption) && nowMs >= ceilingAtOption.value) {
      this.log.debug('iSAMS session absolute ceiling reached', { [ATTR_SESSION_ID]: session.id });
      return { isValid: false, errorMessage: `iSAMS session validation failed; session [${session.id}] reached absolute lifetime ceiling` };
    }

    // Throttle activity timestamp writes so routine GETs do not dirty Express's session blob
    // on every request (preserving `resave: false` and minimizing overlap with concurrent refresh).
    if (Option.isNone(lastActivityAtOption) || nowMs - lastActivityAtOption.value >= ACTIVITY_UPDATE_INTERVAL_MS) {
      session.set('authLastActivityAt', nowMs);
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
