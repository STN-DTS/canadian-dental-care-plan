import { createCookie } from 'react-router';
import type { Cookie } from 'react-router';

import { Option } from 'effect';
import * as Cookies from 'effect/http/Cookies';
import { inject, injectable } from 'inversify';
import { createHash } from 'node:crypto';

import type { AuthCookieConfig } from '~/.server/auth/auth-cookie-config';
import type { AuthHandshakeConfig } from '~/.server/auth/auth-handshake-config';
import { TYPES } from '~/.server/constants/types-constant';

export type IssueAuthHandshakeCookiesInput = Readonly<{
  request: Pick<Request, 'headers'>;
  state: string;
  bindingToken: string;
}>;

/**
 * Manages per-state OIDC handshake browser-binding cookies, including
 * `__Host-` prefixing, React Router cookie parsing/serialization, and
 * bounded pruning of excess abandoned-tab cookies.
 */
export interface AuthHandshakeCookieService {
  /**
   * Builds `Set-Cookie` headers to prune excess stale handshake cookies
   * (when needed) and set the new per-state browser-binding cookie.
   */
  issueCookies(input: IssueAuthHandshakeCookiesInput): Promise<string[]>;

  /**
   * Reads the browser-binding token for the given OIDC `state` from the request.
   */
  readBindingToken(request: Pick<Request, 'headers'>, state: string): Promise<Option.Option<string>>;

  /**
   * Builds a `Set-Cookie` header (`Max-Age=0`) that clears the browser-binding cookie for `state`.
   */
  clearCookie(state: string): Promise<string>;
}

@injectable()
export class DefaultAuthHandshakeCookieService implements AuthHandshakeCookieService {
  private readonly cookieConfig: AuthCookieConfig;
  private readonly handshakeConfig: AuthHandshakeConfig;

  constructor(@inject(TYPES.AuthCookieConfig) cookieConfig: AuthCookieConfig, @inject(TYPES.AuthHandshakeConfig) handshakeConfig: AuthHandshakeConfig) {
    this.cookieConfig = cookieConfig;
    this.handshakeConfig = handshakeConfig;
  }

  async issueCookies({ request, state, bindingToken }: IssueAuthHandshakeCookiesInput): Promise<string[]> {
    const cookieName = this.getCookieName(state);
    const pruneHeaders = await this.buildPrunedCookieHeaders(request.headers.get('cookie'), cookieName);
    const bindingCookieHeader = await this.createCookie(cookieName).serialize(bindingToken);
    return [...pruneHeaders, bindingCookieHeader];
  }

  async readBindingToken(request: Pick<Request, 'headers'>, state: string): Promise<Option.Option<string>> {
    const cookieHeader = request.headers.get('cookie');

    if (!cookieHeader) {
      return Option.none();
    }

    const value: unknown = await this.createCookie(this.getCookieName(state)).parse(cookieHeader);
    return typeof value === 'string' && value.length > 0 ? Option.some(value) : Option.none();
  }

  async clearCookie(state: string): Promise<string> {
    return await this.createCookie(this.getCookieName(state)).serialize('', { maxAge: 0 });
  }

  /**
   * Derives a deterministic per-state cookie name (prefix + 16-hex SHA-256 tag)
   * so concurrent login tabs do not overwrite each other's binding cookie.
   */
  private getCookieName(state: string): string {
    const tag = createHash('sha256').update(state).digest('hex').slice(0, 16);
    return `${this.cookieConfig.handshakeCookiePrefix}${tag}`;
  }

  /**
   * Creates a React Router `Cookie` handle configured with the resolved
   * `__Host-` or `/auth` policy attributes and handshake TTL.
   */
  private createCookie(cookieName: string): Cookie {
    return createCookie(cookieName, {
      path: this.cookieConfig.path,
      maxAge: this.handshakeConfig.ttlSeconds,
      httpOnly: true,
      sameSite: 'lax',
      secure: this.cookieConfig.secure,
    });
  }

  /**
   * Emits `Max-Age=0` clear headers for the oldest excess handshake cookies when
   * the request already carries at least `maxCookies`, capped to `maxCookies`
   * clear headers per response to prevent response-header amplification.
   */
  private async buildPrunedCookieHeaders(cookieHeader: string | null | undefined, newCookieName: string): Promise<string[]> {
    if (!cookieHeader) {
      return [];
    }

    const maxCookies = this.handshakeConfig.maxCookies;
    const existingTxNames = Object.keys(Cookies.parseHeader(cookieHeader)).filter((name) => this.cookieConfig.handshakeCookieNamePattern.test(name) && name !== newCookieName);

    if (existingTxNames.length < maxCookies) {
      return [];
    }

    const maxRetained = maxCookies - 1;
    const clearCount = Math.min(existingTxNames.length - maxRetained, maxCookies);
    return await Promise.all(existingTxNames.slice(0, clearCount).map(async (name) => await this.createCookie(name).serialize('', { maxAge: 0 })));
  }
}
