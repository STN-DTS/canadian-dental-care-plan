import { createContext } from 'react-router';
import type { RouterContextProvider } from 'react-router';

import { Option } from 'effect';

import { findContext, getContext } from '~/.server/middlewares/context-storage';
import { throwAppError } from '~/.server/utils/error-utils';
import type { IdToken, UserinfoToken } from '~/.server/utils/raoidc-utils';
import { ErrorCodes } from '~/errors/error-codes';

export type UserContext = {
  birthdate?: string;
  id: string;
  locale?: string;
  mocked: boolean;
  sin: string;
};

/**
 * React Router context populated with authenticated user details by `authMiddleware`.
 */
export const userContext = createContext<UserContext | null>(null);

/**
 * Gets authenticated user details from provided router context or current request context.
 *
 * @param context - Optional router context provider. Defaults to current request context.
 * @returns Authenticated user details populated by `authMiddleware`.
 * @throws {AppError} When `authMiddleware` has not populated user context.
 */
export function getUser(context?: Readonly<RouterContextProvider>): UserContext {
  const ctx = context ?? getContext();
  const user = ctx.get(userContext);

  if (!user) {
    throwAppError('User context is not available. Ensure that the user has been set in the context.', ErrorCodes.PLT_CTX_USER_UNAVAILABLE);
  }

  return user;
}

/**
 * Finds authenticated user details from provided router context or current request context.
 *
 * Unlike {@link getUser}, this never throws: it returns `Option.none()` outside a request
 * scope or when `authMiddleware` has not populated user context (for example, public routes).
 *
 * @param context - Optional router context provider. Defaults to current request context.
 */
export function findUser(context?: Pick<Readonly<RouterContextProvider>, 'get'>): Option.Option<UserContext> {
  const ctx = context ?? findContext().valueOrUndefined;
  return Option.fromNullishOr(ctx?.get(userContext));
}

/**
 * Builds authenticated user details from RAOIDC session tokens.
 *
 * @returns The user details, or `Option.none()` when the tokens belong to different subjects or
 * the userinfo token has no SIN.
 */
export function createUserContext(idToken: IdToken, userInfoToken: UserinfoToken): Option.Option<UserContext> {
  if (idToken.sub !== userInfoToken.sub || !userInfoToken.sin) {
    return Option.none();
  }

  return Option.some({
    id: idToken.sub,
    sin: userInfoToken.sin,
    locale: userInfoToken.locale,
    mocked: userInfoToken.mocked === true,
    birthdate: userInfoToken.birthdate,
  });
}
