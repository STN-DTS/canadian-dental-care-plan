/**
 * @fileoverview Downloads the test-report archive from a completed PROD tag run
 * and uploads it to SharePoint via Microsoft Graph using Entra ID certificate auth.
 *
 * Modes (invoked by `.github/workflows/upload-prod-test-results-sharepoint.yaml`):
 * - `download`: Saves the originating run attempt's `test-reports-<id>-<attempt>` artifact as `<release-tag>.zip`.
 * - `upload`: Decrypts the base64 PFX in memory via `openssl pkcs12`, acquires a Graph token, and uploads in 10 MiB chunks with overwrite (`replace`).
 * - `cleanup`: Removes the temporary `REPORT_DIRECTORY` under `RUNNER_TEMP`.
 *
 * @example Download reports in GitHub Actions
 * ```bash
 * GH_TOKEN="$GITHUB_TOKEN" GITHUB_API_URL="https://api.github.com" \
 * GITHUB_REPOSITORY="STN-DTS/canadian-dental-care-plan" \
 * GITHUB_EVENT_PATH="/path/to/event.json" GITHUB_ENV="/path/to/github-env" RUNNER_TEMP="/tmp" \
 * node .github/scripts/upload-prod-test-results-sharepoint.ts download
 * ```
 *
 * @example Upload a local archive to SharePoint
 * ```bash
 * GITHUB_STEP_SUMMARY="/tmp/summary" REPORT_ARCHIVE_PATH="/tmp/v1.0.0.zip" \
 * TENANT_ID="<tenant-id>" SHAREPOINT_SITE_URL="https://contoso.sharepoint.com/sites/MySite" \
 * SHAREPOINT_TEST_REPORT_FOLDER="Shared Documents/CDCP/Test Results" \
 * CLIENT_ID="<app-id>" CLIENT_CERT_PFX="<base64-pfx>" CLIENT_CERT_PFX_PASSWORD="<password>" \
 * node .github/scripts/upload-prod-test-results-sharepoint.ts upload
 * ```
 *
 * @example Clean up temporary report directory
 * ```bash
 * RUNNER_TEMP="/tmp" REPORT_DIRECTORY="/tmp/cdcp-sharepoint-reports-XXXXXX" \
 * node .github/scripts/upload-prod-test-results-sharepoint.ts cleanup
 * ```
 */

import { spawnSync } from 'node:child_process';
import { X509Certificate, createPrivateKey, randomUUID, sign } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { appendFile, mkdtemp, open, readFile, rm, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

type Artifact = { id: number; name: string; expired: boolean };
type SourceRun = { id: number; run_attempt: number; head_branch: string };
type SharePointDestination = { host: string; siteSegments: string[]; librarySegment: string; folderSegments: string[] };

const ENTRA_AUTHORITY_URL = 'https://login.microsoftonline.com';
const GRAPH_API_URL = 'https://graph.microsoft.com/v1.0';
/** 10 MiB Graph upload chunk size (multiple of 320 KiB and < 60 MiB fragment limit). */
const GRAPH_CHUNK_SIZE = 32 * 320 * 1024;

class UploadError extends Error {}

function required(name: string): string {
  const value = process.env[name];

  if (!value || /[\r\n]/.test(value)) {
    throw new UploadError(`Required configuration is missing or invalid (${name}).`);
  }

  return value;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function releaseTag(value: unknown): value is string {
  return typeof value === 'string' && /^v[0-9]+\.[0-9]+\.[0-9]+[A-Za-z0-9._-]*$/.test(value) && !/[\r\n]/.test(value);
}

function json(text: string, failure: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new UploadError(failure);
  }
}

function parseHttpsUrl(value: string, failure: string): URL {
  const parsed = URL.parse(value);

  if (parsed?.protocol !== 'https:' || !parsed.host) {
    throw new UploadError(failure);
  }

  return parsed;
}

function decodeSegments(pathname: string, failure: string): string[] {
  try {
    const segments = pathname.split('/').filter(Boolean).map(decodeURIComponent);

    if (segments.some((segment) => segment === '.' || segment === '..')) {
      throw new UploadError(failure);
    }

    return segments;
  } catch {
    throw new UploadError(failure);
  }
}

function sourceRun(value: unknown): SourceRun {
  const run = record(value) ? value['workflow_run'] : undefined;

  if (!record(run) || !positiveInteger(run['id']) || !positiveInteger(run['run_attempt']) || !releaseTag(run['head_branch'])) {
    throw new UploadError('Originating run does not identify a valid release tag, run ID, and attempt.');
  }

  return { id: run['id'], run_attempt: run['run_attempt'], head_branch: run['head_branch'] };
}

function artifactPage(value: unknown): Artifact[] {
  if (!record(value) || !Array.isArray(value['artifacts'])) {
    throw new UploadError('Artifact listing contains invalid data.');
  }

  return value['artifacts'].map((artifact: unknown) => {
    if (!record(artifact) || !positiveInteger(artifact['id']) || typeof artifact['name'] !== 'string' || typeof artifact['expired'] !== 'boolean') {
      throw new UploadError('Artifact listing contains invalid data.');
    }

    return { id: artifact['id'], name: artifact['name'], expired: artifact['expired'] };
  });
}

/** Strips PEM blocks, JWTs, `tempauth`/`sig` query tokens, and raw/encoded secret values. */
function redact(text: string, secrets: readonly string[]): string {
  let sanitized = text
    .replace(/-----BEGIN [^-]+-----[\s\S]*?-----END [^-]+-----/g, '[REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[REDACTED]')
    .replace(/([?&](?:tempauth|sig)=)[^&\s"']+/gi, '$1[REDACTED]');

  const variants = new Set(secrets.filter(Boolean).flatMap((secret) => [secret, encodeURIComponent(secret)]));

  for (const secret of [...variants].sort((a, b) => b.length - a.length)) {
    sanitized = sanitized.replaceAll(secret, '[REDACTED]');
  }

  return sanitized.trim().replace(/\s+/g, ' ').slice(0, 500);
}

function apiErrorDetail(body: string, secrets: readonly string[]): string {
  try {
    const parsed: unknown = JSON.parse(body);

    if (record(parsed)) {
      const message = record(parsed['error']) && typeof parsed['error']['message'] === 'string' ? parsed['error']['message'] : typeof parsed['error_description'] === 'string' ? parsed['error_description'] : undefined;

      if (message) {
        return redact(message, secrets);
      }
    }
  } catch {
    // Fall back to redacting raw text.
  }

  return redact(body, secrets);
}

/** Removes the temporary `REPORT_DIRECTORY` under `RUNNER_TEMP`. */
async function cleanup(): Promise<void> {
  const prefix = 'cdcp-sharepoint-reports-';
  const directory = process.env['REPORT_DIRECTORY'];

  if (!directory) {
    return;
  }

  const path = resolve(directory);
  const leaf = basename(path);

  if (/[\r\n]/.test(directory) || dirname(path) !== resolve(required('RUNNER_TEMP')) || !leaf.startsWith(prefix) || leaf.length === prefix.length) {
    process.stderr.write('Refusing invalid cleanup directory (REPORT_DIRECTORY).\n');
    throw new UploadError('SharePoint upload cleanup failed.');
  }

  try {
    await rm(path, { recursive: true, force: true });
  } catch {
    process.stderr.write('Temporary directory cleanup failed (REPORT_DIRECTORY).\n');
    throw new UploadError('SharePoint upload cleanup failed.');
  }
}

/** Downloads the exact originating run attempt's report artifact to `<release-tag>.zip`. */
async function download(): Promise<void> {
  const run = sourceRun(json(await readFile(required('GITHUB_EVENT_PATH'), 'utf8'), 'Originating run contains invalid JSON.'));
  const artifactName = `test-reports-${run.id}-${run.run_attempt}`;
  const headers = {
    Authorization: `Bearer ${required('GH_TOKEN')}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  const baseUri = `${required('GITHUB_API_URL')}/repos/${required('GITHUB_REPOSITORY')}/actions`;
  const matches: Artifact[] = [];

  /* eslint-disable no-await-in-loop */
  for (let page = 1; ; page++) {
    const response = await fetch(`${baseUri}/runs/${run.id}/artifacts?per_page=100&page=${page}`, { headers });

    if (!response.ok) {
      throw new UploadError(`Listing test-report artifacts failed (HTTP ${response.status}).`);
    }

    const artifacts = artifactPage(json(await response.text(), 'Artifact listing contains invalid JSON.'));
    matches.push(...artifacts.filter((artifact) => artifact.name === artifactName));

    if (artifacts.length < 100) {
      break;
    }
  }
  /* eslint-enable no-await-in-loop */

  const artifact = matches.at(0);

  if (matches.length !== 1 || !artifact || artifact.expired) {
    throw new UploadError('Expected one unexpired test-report artifact from the originating run attempt.');
  }

  const directory = await mkdtemp(join(required('RUNNER_TEMP'), 'cdcp-sharepoint-reports-'));
  const archivePath = join(directory, `${run.head_branch}.zip`);

  try {
    await appendFile(required('GITHUB_ENV'), `REPORT_DIRECTORY=${directory}\nREPORT_ARCHIVE_PATH=${archivePath}\n`);
    const response = await fetch(`${baseUri}/artifacts/${artifact.id}/zip`, { headers });

    if (!response.ok) {
      throw new UploadError(`Downloading test reports failed (HTTP ${response.status}).`);
    }

    if (!response.body) {
      throw new UploadError('Downloaded test-report archive has no body.');
    }

    await pipeline(Readable.from(response.body), createWriteStream(archivePath, { mode: 0o600 }));

    if ((await stat(archivePath)).size === 0) {
      throw new UploadError('Downloaded test-report archive is empty.');
    }
  } catch (error) {
    try {
      await rm(directory, { recursive: true, force: true });
    } catch {
      process.stderr.write('Test-report directory cleanup failed.\n');
    }

    throw error;
  }
}

/**
 * Validates and normalizes `SHAREPOINT_SITE_URL` and `SHAREPOINT_TEST_REPORT_FOLDER`
 * into decoded site, document library, and subfolder segments.
 */
function sharepointDestination(site: string, folder: string): SharePointDestination {
  const parsedSite = parseHttpsUrl(site, 'SharePoint site URL is invalid.');

  if (parsedSite.username || parsedSite.password || parsedSite.search || parsedSite.hash) {
    throw new UploadError('SharePoint site URL is invalid.');
  }

  const siteSegments = decodeSegments(parsedSite.pathname, 'SharePoint site URL is invalid.');
  const trimmedFolder = folder.replace(/\/+$/, '');
  const rawSegments = trimmedFolder.split('/').filter(Boolean);

  if (!trimmedFolder || rawSegments.length === 0 || rawSegments.some((segment) => segment === '.' || segment === '..')) {
    throw new UploadError('SharePoint destination folder is invalid.');
  }

  let relativeSegments = rawSegments;

  if (trimmedFolder.startsWith('/') && siteSegments.length > 0) {
    const matchesSite = rawSegments.length >= siteSegments.length && siteSegments.every((segment, index) => rawSegments[index]?.toLowerCase() === segment.toLowerCase());

    if (!matchesSite) {
      throw new UploadError('SharePoint destination folder is invalid.');
    }

    relativeSegments = rawSegments.slice(siteSegments.length);
  }

  const [librarySegment, ...folderSegments] = relativeSegments;

  if (!librarySegment) {
    throw new UploadError('SharePoint destination folder is invalid.');
  }

  return { host: parsedSite.host, siteSegments, librarySegment, folderSegments };
}

/**
 * Decrypts a base64-encoded PFX in memory via `openssl pkcs12` (password via env,
 * PFX via stdin) and exchanges an RS256 client-assertion JWT for a Graph token.
 */
async function acquireGraphAccessToken(clientId: string, tenant: string, pfxBase64: string, password: string, secrets: readonly string[]): Promise<string> {
  if (!/^[A-Za-z0-9.-]+$/.test(tenant) || tenant === '.' || tenant === '..') {
    throw new UploadError('Microsoft Entra tenant ID is invalid.');
  }

  const pfxBuffer = Buffer.from(pfxBase64, 'base64');
  const runOpenSsl = (extraArgs: readonly string[]) =>
    spawnSync('openssl', ['pkcs12', ...extraArgs, '-clcerts', '-nodes', '-passin', 'env:PFX_PASSWORD'], {
      encoding: 'utf8',
      env: { PATH: process.env['PATH'], PFX_PASSWORD: password },
      input: pfxBuffer,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

  let openssl = runOpenSsl([]);

  if (openssl.status !== 0 && !openssl.error) {
    const legacy = runOpenSsl(['-legacy']);

    if (legacy.status === 0 && !legacy.error) {
      openssl = legacy;
    }
  }

  if (openssl.error || openssl.signal || openssl.status !== 0 || typeof openssl.stdout !== 'string' || !openssl.stdout) {
    const detail = typeof openssl.stderr === 'string' ? redact(openssl.stderr, secrets) : '';
    throw new UploadError(detail ? `SharePoint certificate decryption failed. (${detail})` : 'SharePoint certificate decryption failed.');
  }

  let cert: X509Certificate;
  let key: ReturnType<typeof createPrivateKey>;

  try {
    cert = new X509Certificate(openssl.stdout);
    key = createPrivateKey(openssl.stdout);
  } catch {
    throw new UploadError('SharePoint certificate does not contain a valid X.509 certificate and private key.');
  }

  const tokenUrl = `${ENTRA_AUTHORITY_URL}/${encodeURIComponent(tenant)}/oauth2/v2.0/token`;
  const now = Math.floor(Date.now() / 1000);
  const x5t = Buffer.from(cert.fingerprint.replaceAll(':', ''), 'hex').toString('base64url');
  const signingInput = [
    Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', x5t })).toString('base64url'),
    Buffer.from(JSON.stringify({ aud: tokenUrl, exp: now + 600, iss: clientId, jti: randomUUID(), nbf: now - 60, sub: clientId })).toString('base64url'),
  ].join('.');
  const assertion = `${signingInput}.${sign('RSA-SHA256', Buffer.from(signingInput), key).toString('base64url')}`;

  const response = await fetch(tokenUrl, {
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      client_id: clientId,
      scope: 'https://graph.microsoft.com/.default',
      client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
      client_assertion: assertion,
      grant_type: 'client_credentials',
    }).toString(),
  });
  const text = await response.text();

  if (!response.ok) {
    const detail = apiErrorDetail(text, [...secrets, assertion]);
    throw new UploadError(detail ? `Microsoft Entra authentication failed. (HTTP ${response.status}: ${detail})` : `Microsoft Entra authentication failed. (HTTP ${response.status}).`);
  }

  const data = json(text, 'Microsoft Entra authentication failed (invalid JSON response).');

  if (!record(data) || typeof data['access_token'] !== 'string' || !data['access_token'] || /[\r\n]/.test(data['access_token'])) {
    throw new UploadError('Microsoft Entra authentication returned an invalid access token.');
  }

  return data['access_token'];
}

async function graphJson(url: string, token: string, failure: string, secrets: readonly string[], init: RequestInit = {}): Promise<unknown> {
  const response = await fetch(url, {
    ...init,
    redirect: 'error',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...init.headers },
  });
  const text = await response.text();

  if (!response.ok) {
    const detail = apiErrorDetail(text, secrets);
    throw new UploadError(detail ? `${failure} (HTTP ${response.status}: ${detail})` : `${failure} (HTTP ${response.status}).`);
  }

  return json(text, `${failure} (invalid JSON response).`);
}

/** Resolves the document library drive ID via paginated, case-insensitive `webUrl` matching. */
async function resolveDriveId(siteId: string, destination: SharePointDestination, token: string, secrets: readonly string[]): Promise<string> {
  const expectedSegments = [...destination.siteSegments, destination.librarySegment].map((segment) => segment.toLowerCase());
  let nextUrl: string | undefined = `${GRAPH_API_URL}/sites/${encodeURIComponent(siteId)}/drives?$select=id,webUrl`;

  /* eslint-disable no-await-in-loop */
  while (nextUrl) {
    const data = await graphJson(nextUrl, token, 'Listing SharePoint document libraries failed.', secrets);

    if (!record(data) || !Array.isArray(data['value'])) {
      throw new UploadError('SharePoint document library listing returned invalid data.');
    }

    for (const item of data['value']) {
      if (!record(item) || typeof item['id'] !== 'string' || !item['id'] || typeof item['webUrl'] !== 'string') {
        continue;
      }

      try {
        const driveUrl = parseHttpsUrl(item['webUrl'], 'Invalid drive URL.');

        if (driveUrl.host.toLowerCase() !== destination.host.toLowerCase()) {
          continue;
        }

        const driveSegments = decodeSegments(driveUrl.pathname, 'Invalid drive path.').map((segment) => segment.toLowerCase());

        if (driveSegments.length === expectedSegments.length && driveSegments.every((segment, index) => segment === expectedSegments[index])) {
          return item['id'];
        }
      } catch {
        continue;
      }
    }

    const nextLink = data['@odata.nextLink'];

    if (nextLink === undefined) {
      nextUrl = undefined;
    } else if (typeof nextLink === 'string' && nextLink.startsWith(`${GRAPH_API_URL}/`)) {
      nextUrl = nextLink;
    } else {
      throw new UploadError('SharePoint document library listing returned an invalid pagination link.');
    }
  }
  /* eslint-enable no-await-in-loop */

  throw new UploadError(`SharePoint document library not found (${destination.librarySegment}).`);
}

/** Streams an archive to a pre-authenticated Graph upload URL in 10 MiB chunks. */
async function uploadFileChunks(uploadUrl: string, archivePath: string, fileSize: number, secrets: readonly string[]): Promise<void> {
  const handle = await open(archivePath, 'r');

  try {
    /* eslint-disable no-await-in-loop */
    for (let offset = 0; offset < fileSize;) {
      const length = Math.min(GRAPH_CHUNK_SIZE, fileSize - offset);
      const buffer = Buffer.alloc(length);
      let bytesRead = 0;

      while (bytesRead < length) {
        const result = await handle.read(buffer, bytesRead, length - bytesRead, offset + bytesRead);

        if (result.bytesRead === 0) {
          throw new UploadError('Test-report archive ended unexpectedly while uploading.');
        }

        bytesRead += result.bytesRead;
      }

      const response = await fetch(uploadUrl, {
        method: 'PUT',
        redirect: 'error',
        headers: {
          'Content-Length': String(bytesRead),
          'Content-Range': `bytes ${offset}-${offset + bytesRead - 1}/${fileSize}`,
        },
        body: buffer,
      });

      if (!response.ok) {
        const detail = apiErrorDetail(await response.text(), secrets);
        throw new UploadError(detail ? `SharePoint test-report upload failed. (HTTP ${response.status}: ${detail})` : `SharePoint test-report upload failed. (HTTP ${response.status}).`);
      }

      offset += bytesRead;
    }
    /* eslint-enable no-await-in-loop */
  } finally {
    await handle.close();
  }
}

/** Acquires a Graph token, resolves the destination, uploads `<release-tag>.zip` with overwrite, and writes the step summary. */
async function upload(): Promise<void> {
  const clientId = required('CLIENT_ID');
  const certificate = process.env['CLIENT_CERT_PFX']?.replace(/[\r\n]/g, '');

  if (!certificate) {
    throw new UploadError('SharePoint certificate is required.');
  }

  const password = process.env['CLIENT_CERT_PFX_PASSWORD'] ?? '';
  const tenant = required('TENANT_ID');
  const destination = sharepointDestination(required('SHAREPOINT_SITE_URL'), required('SHAREPOINT_TEST_REPORT_FOLDER'));
  const archive = resolve(required('REPORT_ARCHIVE_PATH'));
  const filename = basename(archive);

  if (!filename.endsWith('.zip') || !releaseTag(filename.slice(0, -4))) {
    throw new UploadError('Test-report archive does not identify a valid release tag.');
  }

  const archiveStat = await stat(archive);

  if (!archiveStat.isFile() || archiveStat.size === 0) {
    throw new UploadError('Test-report archive is missing or empty.');
  }

  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(certificate)) {
    throw new UploadError('SharePoint certificate is not valid base64.');
  }

  const summary = required('GITHUB_STEP_SUMMARY');
  const secrets = [clientId, password, process.env['CLIENT_CERT_PFX'] ?? '', certificate, process.env['GH_TOKEN'] ?? ''];
  const token = await acquireGraphAccessToken(clientId, tenant, certificate, password, secrets);
  secrets.push(token);

  const sitePath = destination.siteSegments.map(encodeURIComponent).join('/');
  const siteUrl = sitePath ? `${GRAPH_API_URL}/sites/${destination.host}:/${sitePath}?$select=id` : `${GRAPH_API_URL}/sites/${destination.host}?$select=id`;
  const siteData = await graphJson(siteUrl, token, 'Resolving SharePoint site failed.', secrets);

  if (!record(siteData) || typeof siteData['id'] !== 'string' || !siteData['id']) {
    throw new UploadError('SharePoint site lookup returned invalid data.');
  }

  const driveId = await resolveDriveId(siteData['id'], destination, token, secrets);
  const itemPath = [...destination.folderSegments, filename].map(encodeURIComponent).join('/');
  const sessionUrl = `${GRAPH_API_URL}/sites/${encodeURIComponent(siteData['id'])}/drives/${encodeURIComponent(driveId)}/root:/${itemPath}:/createUploadSession`;
  const sessionData = await graphJson(sessionUrl, token, 'Creating SharePoint upload session failed.', secrets, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ item: { '@microsoft.graph.conflictBehavior': 'replace' } }),
  });

  if (!record(sessionData) || typeof sessionData['uploadUrl'] !== 'string') {
    throw new UploadError('SharePoint upload session returned invalid data.');
  }

  const parsedUploadUrl = parseHttpsUrl(sessionData['uploadUrl'], 'SharePoint upload session returned an invalid upload URL.');

  if (parsedUploadUrl.host.toLowerCase() !== destination.host.toLowerCase()) {
    throw new UploadError('SharePoint upload session returned an invalid upload URL.');
  }

  secrets.push(sessionData['uploadUrl'], parsedUploadUrl.search);
  await uploadFileChunks(sessionData['uploadUrl'], archive, archiveStat.size, secrets);
  await appendFile(summary, `Uploaded \`${filename}\` to SharePoint.\n`);
}

try {
  switch (process.argv[2]) {
    case 'download':
      await download();
      break;
    case 'upload':
      await upload();
      break;
    case 'cleanup':
      await cleanup();
      break;
    default:
      throw new UploadError('Expected download, upload, or cleanup mode.');
  }

  process.stdout.write('SharePoint report step completed.\n');
} catch (error) {
  process.stderr.write(`${error instanceof UploadError ? error.message : 'SharePoint report step failed.'}\n`);
  process.exitCode = 1;
}
