import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);

interface MockBru {
  deleteVar: (key: string) => void;
  getEnvVar: (key: string) => string | undefined;
  getGlobalEnvVar?: (key: string) => string | undefined;
  getVar: (key: string) => string | undefined;
  interpolate: (value: string) => string;
  resetOauth2Credential: ReturnType<typeof vi.fn>;
  runtimeVars: Map<string, string>;
  setVar: (key: string, value: string) => void;
}

interface VaultSecretsModule {
  DEFAULT_VAULT_MOUNT: string;
  OAUTH2_CREDENTIAL_ID: string;
  assertAllowedRequestUrl: (rawUrl: string) => void;
  loadVaultSecrets: (
    bru: MockBru,
    req: { getUrl: () => string } | undefined,
    options?: {
      env?: NodeJS.ProcessEnv;
      now?: () => number;
      readVaultPath?: (args: { env: NodeJS.ProcessEnv; mount: string; path: string }) => Promise<Record<string, unknown>>;
      ttlMs?: number;
    },
  ) => Promise<{ cached: boolean; loadedKeys?: string[]; stream: string }>;
  resolveStreamEnvironment: (streamValue: unknown) => string;
  resolveVaultAddress: (bru: Pick<MockBru, 'getEnvVar' | 'getGlobalEnvVar'> | undefined, env?: NodeJS.ProcessEnv, readLoginShellVaultAddr?: (env?: NodeJS.ProcessEnv) => Promise<string | undefined>) => Promise<string>;
}

const vaultSecrets = require('./collections/interop/lib/vault-secrets.cjs') as VaultSecretsModule;
const TEST_VAULT_ENV: NodeJS.ProcessEnv = { VAULT_ADDR: 'https://vault.nonprod.example.test' };

function createMockBru(envVars: Record<string, string>, initialRuntimeVars: Record<string, string> = {}, globalEnvVars: Record<string, string> = {}): MockBru {
  const runtimeVars = new Map<string, string>(Object.entries(initialRuntimeVars));

  return {
    runtimeVars,
    getEnvVar: (key) => envVars[key],
    getGlobalEnvVar: (key) => globalEnvVars[key],
    getVar: (key) => runtimeVars.get(key),
    setVar: (key, value) => {
      runtimeVars.set(key, value);
    },
    deleteVar: (key) => {
      runtimeVars.delete(key);
    },
    interpolate: (value) => value.replaceAll(/\{\{(\w+)\}\}/g, (_, name: string) => runtimeVars.get(name) ?? envVars[name] ?? ''),
    resetOauth2Credential: vi.fn(),
  };
}

describe('bruno/collections/interop/lib/vault-secrets', () => {
  describe('resolveStreamEnvironment', () => {
    it('accepts allowlisted nonprod streams', () => {
      expect(vaultSecrets.resolveStreamEnvironment('uat-stream1')).toBe('uat-stream1');
      expect(vaultSecrets.resolveStreamEnvironment('INT-STREAM1')).toBe('int-stream1');
    });

    it('fails closed when no environment is selected or stream is prod/unknown', () => {
      expect(() => vaultSecrets.resolveStreamEnvironment(undefined)).toThrow(/Select a nonprod Interop environment/);
      expect(() => vaultSecrets.resolveStreamEnvironment('prod')).toThrow(/not an allowlisted nonprod Interop stream/);
      expect(() => vaultSecrets.resolveStreamEnvironment('prd-stream1')).toThrow(/not an allowlisted nonprod Interop stream/);
    });
  });

  describe('assertAllowedRequestUrl', () => {
    it('allows nonprod Interop, Entra token endpoint, and localhost', () => {
      expect(() => vaultSecrets.assertAllowedRequestUrl('https://services-nonprd-api.dev.service.gc.ca/uat/stream1/dental-care/code-list/pp/v1/esdc_countries')).not.toThrow();
      expect(() => vaultSecrets.assertAllowedRequestUrl('https://login.microsoftonline.com/9ed55846-8a81-4246-acd8-b1a01abfc0d1/oauth2/v2.0/token')).not.toThrow();
      expect(() => vaultSecrets.assertAllowedRequestUrl('http://localhost:3000/api/health')).not.toThrow();
    });

    it('blocks production hosts, unknown hosts, plain HTTP remote hosts, and prod-like paths', () => {
      expect(() => vaultSecrets.assertAllowedRequestUrl('https://services-api.service.gc.ca/prd/stream1/test')).toThrow(/non-allowlisted host/);
      expect(() => vaultSecrets.assertAllowedRequestUrl('https://services-nonprd-api.dev.service.gc.ca/prd/stream1/test')).toThrow(/production-like Interop path/);
      expect(() => vaultSecrets.assertAllowedRequestUrl('http://services-nonprd-api.dev.service.gc.ca/uat/stream1/test')).toThrow(/Blocked request protocol/);
    });
  });

  describe('resolveVaultAddress', () => {
    it('prefers process env VAULT_ADDR, then Bruno Global Environment, then login shell profile', async () => {
      const bru = createMockBru({}, {}, { VAULT_ADDR: 'https://vault.global.example.test/' });
      const emptyBru = createMockBru({});
      const readLoginShell = vi.fn<() => Promise<string | undefined>>().mockResolvedValue('https://vault.shell.example.test/');

      await expect(vaultSecrets.resolveVaultAddress(bru, { VAULT_ADDR: 'https://vault.env.example.test/' }, readLoginShell)).resolves.toBe('https://vault.env.example.test');
      await expect(vaultSecrets.resolveVaultAddress(bru, {}, readLoginShell)).resolves.toBe('https://vault.global.example.test');
      await expect(vaultSecrets.resolveVaultAddress(emptyBru, {}, readLoginShell)).resolves.toBe('https://vault.shell.example.test');
      expect(readLoginShell).toHaveBeenCalledTimes(1);
    });

    it('fails clearly when VAULT_ADDR is unset or not HTTPS', async () => {
      const bru = createMockBru({});
      const noShellValue = vi.fn<() => Promise<string | undefined>>().mockResolvedValue(undefined);

      await expect(vaultSecrets.resolveVaultAddress(bru, {}, noShellValue)).rejects.toThrow(/VAULT_ADDR is not set/);
      await expect(vaultSecrets.resolveVaultAddress(bru, { VAULT_ADDR: 'http://127.0.0.1:8200' }, noShellValue)).rejects.toThrow(/must use https/);
    });
  });

  describe('loadVaultSecrets', () => {
    it('populates only allowlisted runtime variables via bru.setVar and excludes unrelated overlay secrets', async () => {
      const bru = createMockBru({
        BASE_URI: 'https://services-nonprd-api.dev.service.gc.ca/uat/stream1',
        VAULT_STREAM: 'uat-stream1',
      });
      const req = { getUrl: () => '{{BASE_URI}}/dental-care/code-list/pp/v1/esdc_countries' };

      const vaultDataByPath: Record<string, Record<string, unknown>> = {
        'overlays/uat1': {
          AUTH_JWT_PRIVATE_KEY: 'must-not-be-loaded',
          DOC_UPLOAD_CLIENT_ID: 'CDCP',
          DOC_UPLOAD_CLIENT_SECRET: 'ewdu#secret',
          GC_NOTIFY_API_KEY: 'notify-key',
          INTEROP_API_SUBSCRIPTION_KEY: 'apim-sub-key',
          SESSION_COOKIE_SECRET: 'must-not-be-loaded',
        },
        'interop/auth/uat-stream1-clntcrspnd': {
          DOC_UPLOAD_OAUTH_CLIENT_ID: 'oauth-client-id',
          DOC_UPLOAD_OAUTH_CLIENT_SECRET: 'oauth-client-secret',
          DOC_UPLOAD_OAUTH_SCOPE: 'api://ewdu/.default',
        },
      };

      const readVaultPath = vi.fn<({ path }: { env: NodeJS.ProcessEnv; mount: string; path: string }) => Promise<Record<string, unknown>>>();
      readVaultPath.mockImplementation(async ({ path }) => {
        const entry = await Promise.resolve(vaultDataByPath[path]);

        if (!entry) {
          throw new Error(`Unexpected path: ${path}`);
        }

        return entry;
      });

      const result = await vaultSecrets.loadVaultSecrets(bru, req, { env: TEST_VAULT_ENV, now: () => 1_000, readVaultPath, ttlMs: 60_000 });

      expect(result.cached).toBe(false);
      expect(readVaultPath).toHaveBeenCalledTimes(2);
      expect(readVaultPath).toHaveBeenCalledWith(expect.objectContaining({ mount: vaultSecrets.DEFAULT_VAULT_MOUNT, path: 'overlays/uat1' }));
      expect(readVaultPath).toHaveBeenCalledWith(expect.objectContaining({ mount: vaultSecrets.DEFAULT_VAULT_MOUNT, path: 'interop/auth/uat-stream1-clntcrspnd' }));
      expect(bru.getVar('API_SUB_KEY')).toBe('apim-sub-key');
      expect(bru.getVar('GC_NOTIFY_API_KEY')).toBe('notify-key');
      expect(bru.getVar('EWDU_USERNAME')).toBe('CDCP');
      expect(bru.getVar('EWDU_PASSWORD')).toBe('ewdu#secret');
      expect(bru.getVar('EWDU_OAUTH_CLIENT_ID')).toBe('oauth-client-id');
      expect(bru.getVar('EWDU_OAUTH_CLIENT_SECRET')).toBe('oauth-client-secret');
      expect(bru.getVar('EWDU_OAUTH_SCOPE')).toBe('api://ewdu/.default');
      expect(bru.getVar('AUTH_JWT_PRIVATE_KEY')).toBeUndefined();
      expect(bru.getVar('SESSION_COOKIE_SECRET')).toBeUndefined();
    });

    it('reuses cached runtime secrets within TTL, refreshes on expiry, and clears stale secrets on stream switch', async () => {
      let currentTime = 10_000;
      const readVaultPath = vi.fn<({ path }: { env: NodeJS.ProcessEnv; mount: string; path: string }) => Promise<Record<string, unknown>>>();
      readVaultPath.mockImplementation(async ({ path }) => {
        await Promise.resolve();

        if (path === 'overlays/uat1') {
          return {
            DOC_UPLOAD_CLIENT_ID: 'CDCP',
            DOC_UPLOAD_CLIENT_SECRET: 'uat1-ewdu-password',
            INTEROP_API_SUBSCRIPTION_KEY: 'uat1-sub-key',
          };
        }

        if (path === 'interop/auth/uat-stream1-clntcrspnd') {
          return {
            DOC_UPLOAD_OAUTH_CLIENT_ID: 'uat1-oauth-id',
            DOC_UPLOAD_OAUTH_CLIENT_SECRET: 'uat1-oauth-secret',
            DOC_UPLOAD_OAUTH_SCOPE: 'api://uat1/.default',
          };
        }

        if (path === 'overlays/uat2') {
          return {
            INTEROP_API_SUBSCRIPTION_KEY: 'uat2-sub-key',
          };
        }

        throw new Error(`Unexpected path: ${path}`);
      });

      const uat1Bru = createMockBru({
        BASE_URI: 'https://services-nonprd-api.dev.service.gc.ca/uat/stream1',
        VAULT_STREAM: 'uat-stream1',
      });
      const req = { getUrl: () => '{{BASE_URI}}/dental-care/code-list/pp/v1/esdc_countries' };

      const first = await vaultSecrets.loadVaultSecrets(uat1Bru, req, { env: TEST_VAULT_ENV, now: () => currentTime, readVaultPath, ttlMs: 5_000 });
      expect(first.cached).toBe(false);
      expect(readVaultPath).toHaveBeenCalledTimes(2);

      currentTime += 4_000;
      const second = await vaultSecrets.loadVaultSecrets(uat1Bru, req, { env: TEST_VAULT_ENV, now: () => currentTime, readVaultPath, ttlMs: 5_000 });
      expect(second.cached).toBe(true);
      expect(readVaultPath).toHaveBeenCalledTimes(2);

      // Switching from uat-stream1 to uat-stream2 must evict uat1 EWDU/OAuth secrets and reset cached OAuth2 token.
      const uat2Bru = createMockBru(
        {
          BASE_URI: 'https://services-nonprd-api.dev.service.gc.ca/uat/stream2',
          VAULT_STREAM: 'uat-stream2',
        },
        Object.fromEntries(uat1Bru.runtimeVars),
      );

      const switched = await vaultSecrets.loadVaultSecrets(uat2Bru, req, { env: TEST_VAULT_ENV, now: () => currentTime, readVaultPath, ttlMs: 5_000 });
      expect(switched.cached).toBe(false);
      expect(uat2Bru.getVar('API_SUB_KEY')).toBe('uat2-sub-key');
      expect(uat2Bru.getVar('EWDU_PASSWORD')).toBeUndefined();
      expect(uat2Bru.getVar('EWDU_OAUTH_CLIENT_SECRET')).toBeUndefined();
      expect(uat2Bru.resetOauth2Credential).toHaveBeenCalledWith(vaultSecrets.OAUTH2_CREDENTIAL_ID);
    });

    it('blocks disallowed target URLs before calling Vault', async () => {
      const bru = createMockBru({
        BASE_URI: 'https://services-api.service.gc.ca/prd/stream1',
        VAULT_STREAM: 'uat-stream1',
      });
      const req = { getUrl: () => '{{BASE_URI}}/dental-care/code-list/pp/v1/esdc_countries' };
      const readVaultPath = vi.fn<({ path }: { env: NodeJS.ProcessEnv; mount: string; path: string }) => Promise<Record<string, unknown>>>();

      await expect(vaultSecrets.loadVaultSecrets(bru, req, { env: TEST_VAULT_ENV, readVaultPath })).rejects.toThrow(/non-allowlisted host/);
      expect(readVaultPath).not.toHaveBeenCalled();
    });
  });
});
