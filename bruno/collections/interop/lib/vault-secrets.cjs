'use strict';

const { execFile, spawnSync } = require('node:child_process');
const { basename } = require('node:path');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);

const DEFAULT_VAULT_MOUNT = 'canada-dental-care-plan';
const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000;
const VAULT_CLI_TIMEOUT_MS = 15_000;
const VAULT_CLI_MAX_BUFFER_BYTES = 1024 * 1024;
const OAUTH2_CREDENTIAL_ID = 'ewdu-client-credentials';

const CACHE_STREAM_VAR = '_VAULT_LOADED_STREAM';
const CACHE_EXPIRES_VAR = '_VAULT_LOADED_EXPIRES_AT';
const LOGIN_SHELL_TIMEOUT_MS = 5_000;
const ALLOWED_LOGIN_SHELLS = new Set([
  '/bin/bash',
  '/usr/bin/bash',
  '/usr/local/bin/bash',
  '/opt/homebrew/bin/bash',
  '/bin/zsh',
  '/usr/bin/zsh',
  '/usr/local/bin/zsh',
  '/opt/homebrew/bin/zsh',
  '/bin/sh',
  '/usr/bin/sh',
  '/usr/bin/fish',
  '/usr/local/bin/fish',
  '/opt/homebrew/bin/fish',
]);

/**
 * Single source of truth mapping each allowlisted nonprod Interop stream to its
 * HashiCorp Vault KV v2 paths and the exact in-memory runtime variables populated
 * via `bru.setVar`.
 *
 * When Interop credentials move out of `overlays/*` into dedicated stream-scoped
 * Vault paths, update only this table.
 */
const STREAM_VAULT_MAPPINGS = Object.freeze({
  'int-stream1': Object.freeze([
    Object.freeze({
      path: 'overlays/int1',
      properties: Object.freeze({
        INTEROP_API_SUBSCRIPTION_KEY: 'API_SUB_KEY',
        GC_NOTIFY_API_KEY: 'GC_NOTIFY_API_KEY',
      }),
    }),
    Object.freeze({
      path: 'interop/auth/int-stream1-clntcrspnd',
      properties: Object.freeze({
        DOC_UPLOAD_OAUTH_CLIENT_ID: 'EWDU_OAUTH_CLIENT_ID',
        DOC_UPLOAD_OAUTH_CLIENT_SECRET: 'EWDU_OAUTH_CLIENT_SECRET',
        DOC_UPLOAD_OAUTH_SCOPE: 'EWDU_OAUTH_SCOPE',
      }),
    }),
  ]),
  'uat-stream1': Object.freeze([
    Object.freeze({
      path: 'overlays/uat1',
      properties: Object.freeze({
        INTEROP_API_SUBSCRIPTION_KEY: 'API_SUB_KEY',
        GC_NOTIFY_API_KEY: 'GC_NOTIFY_API_KEY',
        DOC_UPLOAD_CLIENT_ID: 'EWDU_USERNAME',
        DOC_UPLOAD_CLIENT_SECRET: 'EWDU_PASSWORD',
      }),
    }),
    Object.freeze({
      path: 'interop/auth/uat-stream1-clntcrspnd',
      properties: Object.freeze({
        DOC_UPLOAD_OAUTH_CLIENT_ID: 'EWDU_OAUTH_CLIENT_ID',
        DOC_UPLOAD_OAUTH_CLIENT_SECRET: 'EWDU_OAUTH_CLIENT_SECRET',
        DOC_UPLOAD_OAUTH_SCOPE: 'EWDU_OAUTH_SCOPE',
      }),
    }),
  ]),
  'uat-stream2': Object.freeze([
    Object.freeze({
      path: 'overlays/uat2',
      properties: Object.freeze({
        INTEROP_API_SUBSCRIPTION_KEY: 'API_SUB_KEY',
        GC_NOTIFY_API_KEY: 'GC_NOTIFY_API_KEY',
      }),
    }),
  ]),
  'uat-stream3': Object.freeze([
    Object.freeze({
      path: 'overlays/int2',
      properties: Object.freeze({
        INTEROP_API_SUBSCRIPTION_KEY: 'API_SUB_KEY',
        GC_NOTIFY_API_KEY: 'GC_NOTIFY_API_KEY',
      }),
    }),
  ]),
  'uat-stream4': Object.freeze([
    Object.freeze({
      path: 'overlays/otto',
      properties: Object.freeze({
        INTEROP_API_SUBSCRIPTION_KEY: 'API_SUB_KEY',
        GC_NOTIFY_API_KEY: 'GC_NOTIFY_API_KEY',
      }),
    }),
  ]),
  'prf-stream1': Object.freeze([
    Object.freeze({
      path: 'overlays/perf',
      properties: Object.freeze({
        INTEROP_API_SUBSCRIPTION_KEY: 'API_SUB_KEY',
        GC_NOTIFY_API_KEY: 'GC_NOTIFY_API_KEY',
      }),
    }),
    Object.freeze({
      path: 'interop/auth/prf-stream1-clntcrspnd',
      properties: Object.freeze({
        DOC_UPLOAD_OAUTH_CLIENT_ID: 'EWDU_OAUTH_CLIENT_ID',
        DOC_UPLOAD_OAUTH_CLIENT_SECRET: 'EWDU_OAUTH_CLIENT_SECRET',
        DOC_UPLOAD_OAUTH_SCOPE: 'EWDU_OAUTH_SCOPE',
      }),
    }),
  ]),
});

const MANAGED_SECRET_VARS = Object.freeze([...new Set(Object.values(STREAM_VAULT_MAPPINGS).flatMap((mappings) => mappings.flatMap((mapping) => Object.values(mapping.properties))))]);

const ALLOWED_NONPROD_HOSTS = new Set(['services-nonprd-api.dev.service.gc.ca', 'login.microsoftonline.com', 'int16-ssl.services.gc.qat', 'am-api-dev.dev-dp.dts-stn.com', 'esdc-gcsignin-isams-test.verify.ibm.com', 'localhost', '127.0.0.1', '[::1]']);

const ALLOWED_NONPROD_HOST_SUFFIXES = Object.freeze(['.sade.hrdc-drhc.gc.ca']);

function resolveStreamEnvironment(streamValue) {
  if (typeof streamValue !== 'string' || streamValue.trim() === '') {
    throw new Error('Select a nonprod Interop environment in Bruno (e.g. "UAT - Stream1" or "INT - Stream1") before sending a request.');
  }

  const normalized = streamValue.trim().toLowerCase();

  if (!Object.hasOwn(STREAM_VAULT_MAPPINGS, normalized)) {
    throw new Error(`Environment VAULT_STREAM "${streamValue}" is not an allowlisted nonprod Interop stream. Allowed streams: ${Object.keys(STREAM_VAULT_MAPPINGS).join(', ')}.`);
  }

  return normalized;
}

function assertAllowedRequestUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.trim() === '') {
    throw new Error('Request URL is required.');
  }

  let parsed;

  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Request URL is invalid: "${rawUrl}".`);
  }

  const hostname = parsed.hostname.toLowerCase();
  const isAllowedProtocol = parsed.protocol === 'https:' || (parsed.protocol === 'http:' && (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]'));

  if (!isAllowedProtocol) {
    throw new Error(`Blocked request protocol "${parsed.protocol}" for host "${hostname}". Use HTTPS for non-local targets.`);
  }

  const isAllowedHost = ALLOWED_NONPROD_HOSTS.has(hostname) || ALLOWED_NONPROD_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix));

  if (!isAllowedHost) {
    throw new Error(`Blocked request to non-allowlisted host "${hostname}". Production and unknown hosts are disallowed.`);
  }

  const pathname = parsed.pathname.toLowerCase();

  if (hostname === 'services-nonprd-api.dev.service.gc.ca' && (/^\/(prd|prod)(\/|$)/.test(pathname) || pathname.includes('/prd-'))) {
    throw new Error(`Blocked production-like Interop path "${parsed.pathname}".`);
  }
}

function getCacheTtlMs(env = process.env) {
  const raw = env['BRUNO_VAULT_CACHE_TTL_MS'];

  if (raw === undefined || raw === '') {
    return DEFAULT_CACHE_TTL_MS;
  }

  const parsed = Number(raw);

  if (!Number.isFinite(parsed) || parsed < 0) {
    return DEFAULT_CACHE_TTL_MS;
  }

  return parsed;
}

async function defaultReadSystemVaultAddr(env = process.env, platform = process.platform) {
  if (platform === 'win32') {
    const psScript = "$v=[Environment]::GetEnvironmentVariable('VAULT_ADDR','User'); if (-not $v) { $v=[Environment]::GetEnvironmentVariable('VAULT_ADDR','Machine') }; $v";

    for (const executable of ['pwsh', 'powershell']) {
      try {
        // eslint-disable-next-line no-await-in-loop -- fallback only when pwsh is unavailable
        const { stdout } = await execFileAsync(executable, ['-NoProfile', '-NonInteractive', '-Command', psScript], {
          env,
          timeout: LOGIN_SHELL_TIMEOUT_MS,
          maxBuffer: 4096,
        });
        const trimmed = stdout.trim();

        if (trimmed.length > 0) {
          return trimmed;
        }

        return;
      } catch (error) {
        if (error && typeof error === 'object' && error.code === 'ENOENT') {
          continue;
        }

        return;
      }
    }

    return;
  }

  const candidateShell = typeof env['SHELL'] === 'string' && ALLOWED_LOGIN_SHELLS.has(env['SHELL']) ? env['SHELL'] : platform === 'darwin' ? '/bin/zsh' : '/bin/bash';
  const printCommand = basename(candidateShell) === 'fish' ? 'printf %s $VAULT_ADDR' : 'printf %s "${VAULT_ADDR:-}"';

  try {
    const { stdout } = await execFileAsync(candidateShell, ['-lc', printCommand], {
      env,
      timeout: LOGIN_SHELL_TIMEOUT_MS,
      maxBuffer: 4096,
    });

    const trimmed = stdout.trim();

    return trimmed.length > 0 ? trimmed : undefined;
  } catch {
    return;
  }
}

async function resolveVaultAddress(bru, env = process.env, readSystemVaultAddr = defaultReadSystemVaultAddr) {
  const candidates = [
    env['VAULT_ADDR'],
    typeof bru?.getProcessEnv === 'function' ? bru.getProcessEnv('VAULT_ADDR') : undefined,
    typeof bru?.getGlobalEnvVar === 'function' ? bru.getGlobalEnvVar('VAULT_ADDR') : undefined,
    typeof bru?.getEnvVar === 'function' ? bru.getEnvVar('VAULT_ADDR') : undefined,
  ];

  let rawAddress = candidates.find((value) => typeof value === 'string' && value.trim() !== '')?.trim();
  rawAddress ??= (await readSystemVaultAddr(env))?.trim();

  if (!rawAddress) {
    throw new Error('VAULT_ADDR is not set. Set VAULT_ADDR="https://<nonprod-vault-host>" in your login profile (~/.bash_profile, ~/.zprofile, ~/.profile, or Windows User environment variables), or in a Bruno Global Environment (see bruno/README.md).');
  }

  let parsed;

  try {
    parsed = new URL(rawAddress);
  } catch {
    throw new Error(`VAULT_ADDR is not a valid URL: "${rawAddress}".`);
  }

  if (parsed.protocol !== 'https:') {
    throw new Error(`VAULT_ADDR must use https:// (received "${parsed.protocol}").`);
  }

  return parsed.origin + parsed.pathname.replace(/\/+$/, '');
}

async function defaultReadVaultPath({ mount, path, env }) {
  try {
    const { stdout } = await execFileAsync('vault', ['kv', 'get', `-mount=${mount}`, '-format=json', path], {
      env,
      timeout: VAULT_CLI_TIMEOUT_MS,
      maxBuffer: VAULT_CLI_MAX_BUFFER_BYTES,
    });

    const parsed = JSON.parse(stdout);
    const data = parsed?.data?.data;

    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error(`Vault KV v2 path "${mount}/${path}" returned an unexpected payload.`);
    }

    return data;
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') {
      throw new Error('HashiCorp Vault CLI ("vault") was not found in PATH. Install it and run `vault login -method=oidc`.');
    }

    const stderr = error && typeof error === 'object' && typeof error.stderr === 'string' ? error.stderr : '';

    if (/permission denied|missing client token|invalid token|token expired|code: 403/i.test(stderr)) {
      throw new Error(`HashiCorp Vault denied access to "${mount}/${path}". Run \`vault login -method=oidc\` and verify your nonprod Vault policy.`);
    }

    if (/connect:|connection refused|no such host|i\/o timeout|VAULT_ADDR/i.test(stderr)) {
      throw new Error(`Unable to reach HashiCorp Vault for "${mount}/${path}". Verify VAULT_ADDR and network connectivity.`);
    }

    if (error instanceof Error && error.message.startsWith('Vault KV v2 path')) {
      throw error;
    }

    throw new Error(`Failed to read HashiCorp Vault path "${mount}/${path}". Verify VAULT_ADDR, authentication (\`vault login -method=oidc\`), and path existence.`);
  }
}

function clearManagedRuntimeSecrets(bru) {
  for (const variableName of MANAGED_SECRET_VARS) {
    bru.deleteVar(variableName);
  }

  bru.deleteVar(CACHE_STREAM_VAR);
  bru.deleteVar(CACHE_EXPIRES_VAR);

  if (typeof bru.resetOauth2Credential === 'function') {
    bru.resetOauth2Credential(OAUTH2_CREDENTIAL_ID);
  }
}

/**
 * Collection-level Bruno `before-request` loader.
 *
 * Validates that the active environment and request URL target an allowlisted
 * nonprod stream, then fetches only the mapped secrets from HashiCorp Vault into
 * Bruno's in-memory runtime variables (`bru.setVar`) with a short TTL — never
 * writing secrets to `.env` or any file on disk.
 */
async function loadVaultSecrets(bru, req, options = {}) {
  const stream = resolveStreamEnvironment(bru.getEnvVar('VAULT_STREAM'));

  if (req && typeof req.getUrl === 'function') {
    const rawUrl = req.getUrl();
    const resolvedUrl = typeof bru.interpolate === 'function' ? bru.interpolate(rawUrl) : rawUrl;
    assertAllowedRequestUrl(resolvedUrl);
  }

  const env = options.env ?? process.env;
  const readSystemVaultAddr = options.readSystemVaultAddr ?? defaultReadSystemVaultAddr;
  const vaultAddr = await resolveVaultAddress(bru, env, readSystemVaultAddr);
  const effectiveEnv = { ...env, VAULT_ADDR: vaultAddr };
  const configuredMount = effectiveEnv['BRUNO_VAULT_MOUNT']?.trim();
  const mount = configuredMount && configuredMount.length > 0 ? configuredMount : DEFAULT_VAULT_MOUNT;
  const ttlMs = options.ttlMs ?? getCacheTtlMs(effectiveEnv);
  const now = options.now ?? Date.now;
  const readVaultPath = options.readVaultPath ?? defaultReadVaultPath;

  const loadedStream = bru.getVar(CACHE_STREAM_VAR);
  const expiresAt = Number(bru.getVar(CACHE_EXPIRES_VAR));

  if (ttlMs > 0 && loadedStream === stream && Number.isFinite(expiresAt) && expiresAt > now()) {
    return { cached: true, stream };
  }

  // Always evict any previous stream's secrets and cached OAuth2 token before refreshing
  // so a failed Vault read or stream switch never leaves stale credentials in memory.
  clearManagedRuntimeSecrets(bru);

  const mappings = STREAM_VAULT_MAPPINGS[stream];
  const entries = await Promise.all(
    mappings.map(async (mapping) => ({
      mapping,
      secretData: await readVaultPath({ env: effectiveEnv, mount, path: mapping.path }),
    })),
  );

  const loadedKeys = [];

  for (const { mapping, secretData } of entries) {
    for (const [vaultProperty, variableName] of Object.entries(mapping.properties)) {
      const value = secretData[vaultProperty];

      if (typeof value === 'string' && value.trim() !== '') {
        bru.setVar(variableName, value);
        loadedKeys.push(variableName);
      }
    }
  }

  if (ttlMs > 0) {
    bru.setVar(CACHE_STREAM_VAR, stream);
    bru.setVar(CACHE_EXPIRES_VAR, String(now() + ttlMs));
  }

  return { cached: false, loadedKeys, stream };
}

module.exports = {
  ALLOWED_NONPROD_HOSTS,
  DEFAULT_CACHE_TTL_MS,
  DEFAULT_VAULT_MOUNT,
  MANAGED_SECRET_VARS,
  OAUTH2_CREDENTIAL_ID,
  STREAM_VAULT_MAPPINGS,
  assertAllowedRequestUrl,
  clearManagedRuntimeSecrets,
  loadVaultSecrets,
  resolveStreamEnvironment,
  resolveVaultAddress,
};

if (require.main === module) {
  (async () => {
    const args = process.argv.slice(2);

    if (!args.includes('--login')) {
      process.stderr.write('Usage: node bruno/collections/interop/lib/vault-secrets.cjs --login\n');
      process.exitCode = 1;

      return;
    }

    const vaultAddr = await resolveVaultAddress(undefined, process.env);
    const result = spawnSync('vault', ['login', '-method=oidc', '-no-print'], {
      env: { ...process.env, VAULT_ADDR: vaultAddr },
      stdio: 'inherit',
    });

    if (result.error) {
      if (result.error.code === 'ENOENT') {
        throw new Error('HashiCorp Vault CLI ("vault") was not found in PATH. Install it from https://developer.hashicorp.com/vault/install.');
      }

      throw result.error;
    }

    process.exitCode = result.status ?? 1;
  })().catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Error: ${message}\n`);
    process.exitCode = 1;
  });
}
