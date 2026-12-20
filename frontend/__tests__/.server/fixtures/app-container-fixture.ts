import { RouterContextProvider } from 'react-router';

import type { Container } from 'inversify';
import { generateKeyPairSync } from 'node:crypto';
import { vi } from 'vitest';

import type { AppContainerProvider } from '~/.server/app-container-provider';
import { TYPES } from '~/.server/constants';
import { userContext } from '~/.server/context/user-context';
import type { UserContext } from '~/.server/context/user-context';
import { contextStorageMiddleware } from '~/.server/middlewares/context-storage';
import { deleteSingleton } from '~/.server/utils/instance-registry';

export type ContainerTestEnv = Readonly<{
  authProvider: 'isams' | 'raoidc';
  mocks: 'all' | 'none';
  sessionStorage: 'memory' | 'redis';
}>;

/** Covers both auth providers, both session stores, and the default and mocked binding variants. */
export const containerTestEnvs: readonly ContainerTestEnv[] = (['raoidc', 'isams'] as const).flatMap((authProvider) =>
  (['memory', 'redis'] as const).flatMap((sessionStorage) => (['none', 'all'] as const).map((mocks) => ({ authProvider, mocks, sessionStorage }))),
);

function createKeyPair(): { privateKey: string; publicKey: string } {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'der' }, publicKeyEncoding: { type: 'spki', format: 'der' } });
  return { privateKey: privateKey.toString('base64'), publicKey: publicKey.toString('base64') };
}

const signingKey = createKeyPair();
const encryptionKey = createKeyPair().privateKey;

export function configureContainerTestEnv({ authProvider, mocks, sessionStorage }: ContainerTestEnv = { authProvider: 'raoidc', mocks: 'none', sessionStorage: 'memory' }): void {
  const common = {
    NODE_ENV: 'test',
    AUTH_JWT_PRIVATE_KEY: signingKey.privateKey,
    AUTH_JWT_PUBLIC_KEY: signingKey.publicKey,
    AUTH_LOGOUT_REDIRECT_URL: 'https://auth.example.test/logout',
    AUTH_RASCL_LOGOUT_URL: 'https://auth.example.test/signout',
    ENABLED_FEATURES: 'hcaptcha',
    ENABLED_MOCKS: mocks === 'all' ? 'cct,code-tables,evidentiary-document,gc-notify,power-platform,profile,status-check,verification-code,wsaddress' : '',
    GC_NOTIFY_API_KEY: 'synthetic-notify-key',
    INTEROP_API_BASE_URI: 'https://interop.example.test',
    INTEROP_API_SUBSCRIPTION_KEY: 'synthetic-key',
    INTEROP_DOCUMENT_UPLOAD_PROVIDER: mocks === 'all' ? 'mock' : 'default',
    INTEROP_DOCUMENT_UPLOAD_OAUTH_CLIENT_ID: 'synthetic-upload-client',
    INTEROP_DOCUMENT_UPLOAD_OAUTH_CLIENT_SECRET: 'synthetic-upload-secret',
    INTEROP_DOCUMENT_UPLOAD_OAUTH_ISSUER: 'https://upload-auth.example.test/oauth2',
    INTEROP_DOCUMENT_UPLOAD_OAUTH_SCOPE: 'document-upload',
    EWDU_ENCAPSULATION_PASSWORD: 'synthetic-ewdu-password',
    SESSION_STORAGE_TYPE: sessionStorage,
  };
  const provider =
    authProvider === 'isams'
      ? {
          AUTH_PROVIDER: 'isams',
          AUTH_ISAMS_CLIENT_ID: 'cdcp-isams-client',
          AUTH_ISAMS_ENCRYPTION_PRIVATE_KEY: encryptionKey,
          AUTH_ISAMS_ISSUER_URL: 'https://isams.example.test/oauth2',
          AUTH_ISAMS_SCOPE: 'openid profile email account-mapper:read',
          INTEROP_ACCOUNT_MAPPER_BASE_URI: 'https://account-mapper.example.test',
          INTEROP_ACCOUNT_MAPPER_PROVIDER: mocks === 'all' ? 'mock' : 'default',
        }
      : {
          AUTH_PROVIDER: 'raoidc',
          AUTH_RAOIDC_BASE_URL: 'https://auth.example.test',
          AUTH_RAOIDC_CLIENT_ID: 'test-client',
        };

  for (const [key, value] of Object.entries({ ...common, ...provider })) {
    vi.stubEnv(key, value);
  }

  deleteSingleton('serverEnv');
  deleteSingleton('clientEnv');
}

export function restoreContainerTestEnv(): void {
  deleteSingleton('serverEnv');
  deleteSingleton('clientEnv');
  vi.unstubAllEnvs();
}

/** Runs a callback inside the same request-local storage used by React Router middleware. */
export async function runInRequest<T>(user: UserContext | undefined, callback: () => Promise<T> | T): Promise<T> {
  const request = new Request('https://example.test/letters');
  const context = new RouterContextProvider();
  context.set(userContext, user ?? null);
  let result: { value: T } | undefined;

  await contextStorageMiddleware({ context, params: {}, pattern: '/letters', request, url: new URL(request.url) }, async () => {
    result = { value: await callback() };
    return new Response();
  });

  if (!result) {
    throw new Error('Request middleware did not run the test callback.');
  }

  return result.value;
}

/** Resolve real application graphs without making downstream network calls. */
export function resolveRequestServices(container: AppContainerProvider | Container): void {
  container.get(TYPES.SecurityHandler);
  container.get(TYPES.ProfileService);
  container.get(TYPES.LetterService);
  container.get(TYPES.CountryService);
  container.get(TYPES.ApplicationYearService);
}
