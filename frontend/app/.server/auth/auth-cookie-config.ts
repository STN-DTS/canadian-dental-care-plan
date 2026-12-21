import { inject, injectable } from 'inversify';

import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants/types-constant';

const AUTH_HANDSHAKE_COOKIE_PREFIX = 'cdcp_auth_tx_';
const AUTH_HANDSHAKE_HOST_COOKIE_PREFIX = '__Host-cdcp_auth_tx_';
const AUTH_COOKIE_PATH = '/auth';
const SAFE_TX_COOKIE_NAME_PATTERN = /^cdcp_auth_tx_[0-9a-f]{16}$/;
const SAFE_HOST_TX_COOKIE_NAME_PATTERN = /^__Host-cdcp_auth_tx_[0-9a-f]{16}$/;

type AuthCookieConfig_ServerConfig = Pick<ServerConfig, 'NODE_ENV' | 'SESSION_COOKIE_SECURE'>;

/**
 * Cookie attributes configuration for OIDC handshake browser-binding cookies,
 * resolved once from the validated server config and registered as a singleton in Inversify DI.
 *
 * Always host-locks handshake cookies with the RFC 6265bis `__Host-` prefix
 * (`Path=/`, `Secure`, no `Domain`) whenever `secure` is enabled to prevent
 * sibling-subdomain cookie tossing, regardless of `SESSION_COOKIE_DOMAIN`.
 */
@injectable()
export class AuthCookieConfig {
  readonly secure: boolean;
  readonly path: string;
  readonly handshakeCookiePrefix: string;
  readonly handshakeCookieNamePattern: RegExp;

  constructor(@inject(TYPES.ServerConfig) serverConfig: AuthCookieConfig_ServerConfig) {
    const isProduction = serverConfig.NODE_ENV === 'production';
    this.secure = serverConfig.SESSION_COOKIE_SECURE ? isProduction : false;
    this.path = this.secure ? '/' : AUTH_COOKIE_PATH;
    this.handshakeCookiePrefix = this.secure ? AUTH_HANDSHAKE_HOST_COOKIE_PREFIX : AUTH_HANDSHAKE_COOKIE_PREFIX;
    this.handshakeCookieNamePattern = this.secure ? SAFE_HOST_TX_COOKIE_NAME_PATTERN : SAFE_TX_COOKIE_NAME_PATTERN;
  }
}
