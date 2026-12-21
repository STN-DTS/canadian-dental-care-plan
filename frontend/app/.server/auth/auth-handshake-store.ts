import { Data, Schema } from 'effect';
import type { Result } from 'effect';

const SAFE_STATE_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export const AuthHandshakeSchema = Schema.Struct({
  codeVerifier: Schema.String,
  maxAge: Schema.optionalKey(Schema.Number),
  nonce: Schema.String,
  returnUrl: Schema.String,
});

export type AuthHandshake = Schema.Schema.Type<typeof AuthHandshakeSchema>;

export type CreateAuthHandshakeInput = Readonly<{
  state: string;
  codeVerifier: string;
  maxAge?: number;
  nonce: string;
  returnUrl: string;
}>;

export type CreateAuthHandshakeResult = Readonly<{
  bindingToken: string;
}>;

export class AuthHandshakeNotFoundError extends Data.TaggedError('AuthHandshakeNotFoundError') {}

export class AuthHandshakeBindingMismatchError extends Data.TaggedError('AuthHandshakeBindingMismatchError') {}

export type AuthHandshakeConsumeError = AuthHandshakeNotFoundError | AuthHandshakeBindingMismatchError;

export type ConsumeAuthHandshakeResult = Result.Result<AuthHandshake, AuthHandshakeConsumeError>;

/**
 * Backend-agnostic per-state OIDC handshake store contract, implemented by
 * `auth-handshake-store-memory.ts` and `auth-handshake-store-redis.ts`.
 */
export interface AuthHandshakeStore {
  create(input: CreateAuthHandshakeInput): Promise<CreateAuthHandshakeResult>;
  consume(state: string, bindingToken: string): Promise<ConsumeAuthHandshakeResult>;
}

export function isValidAuthState(state: string | undefined): state is string {
  return typeof state === 'string' && SAFE_STATE_PATTERN.test(state);
}
