import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { X509Certificate, verify } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { test } from 'vitest';

type DownloadOptions = {
  sourceEvent?: unknown;
  eventText?: string;
  listText?: string;
  pages?: unknown[];
  empty?: boolean;
  listStatus?: number;
  downloadStatus?: number;
};

type HttpCall = {
  url: string;
  method: string;
  redirect: string | null;
  authorization: string | null;
  contentRange: string | null;
  bodyLength: number;
  bodyText: string | null;
};

type UploadOptions = {
  failSummary?: boolean;
  missingOpenSsl?: boolean;
  certificate?: string;
  password?: string;
  emptyArchive?: boolean;
  archiveSize?: number;
  missingCredential?: boolean;
  tenantId?: string;
  siteUrl?: string;
  folder?: string;
  drivesPages?: unknown[];
  failStep?: 'token' | 'site' | 'drives' | 'session' | 'chunk';
  graphToken?: string;
  uploadSessionUrl?: string;
};

type TestPfxFixture = {
  pfxBase64: string;
  certificate: X509Certificate;
  x5t: string;
};

function createTestPfx(password: string): TestPfxFixture {
  const dir = mkdtempSync(join(tmpdir(), 'cdcp-pfx-fixture-'));

  try {
    const keyPath = join(dir, 'key.pem');
    const certPath = join(dir, 'cert.pem');
    const pfxPath = join(dir, 'cert.pfx');
    const req = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-keyout', keyPath, '-out', certPath, '-days', '1', '-nodes', '-subj', '/CN=cdcp-sharepoint-test'], { encoding: 'utf8' });
    assert.equal(req.status, 0, req.stderr);
    const exp = spawnSync('openssl', ['pkcs12', '-export', '-out', pfxPath, '-inkey', keyPath, '-in', certPath, '-passout', 'env:PFX_PASS'], {
      encoding: 'utf8',
      env: { ...process.env, PFX_PASS: password },
    });
    assert.equal(exp.status, 0, exp.stderr);
    const certificate = new X509Certificate(readFileSync(certPath));
    const x5t = Buffer.from(certificate.fingerprint.replaceAll(':', ''), 'hex').toString('base64url');
    return {
      pfxBase64: readFileSync(pfxPath).toString('base64'),
      certificate,
      x5t,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const defaultSecretCanary = 'token-email@example.test-123456789';
const defaultPfx = createTestPfx(defaultSecretCanary);
const dashPasswordPfx = createTestPfx('-dash-password');

const script = fileURLToPath(new URL('./upload-prod-test-results-sharepoint.ts', import.meta.url));
const workflow = readFileSync(new URL('../workflows/upload-prod-test-results-sharepoint.yaml', import.meta.url), 'utf8');
const artifact = { id: 123, name: 'test-reports-42-3', expired: false };
const event = {
  workflow_run: { id: 42, run_attempt: 3, head_branch: 'v1.2.3-rc.1', conclusion: 'success', event: 'push', head_repository: { full_name: 'org/repo' } },
};
const fakeFetch = `
import fs from 'node:fs';
globalThis.fetch = async (url) => {
  fs.appendFileSync(process.env.FETCH_CALLS, String(url) + '\\n');
  if (String(url).endsWith('/zip')) {
    return new Response(process.env.EMPTY_ARCHIVE === 'true' ? '' : 'zip-content', { status: Number(process.env.DOWNLOAD_STATUS || 200) });
  }
  const pages = JSON.parse(process.env.ARTIFACT_PAGES);
  const page = Number(new URL(url).searchParams.get('page'));
  return new Response(process.env.LIST_TEXT || JSON.stringify(pages[page - 1] ?? { artifacts: [] }), { status: Number(process.env.LIST_STATUS || 200) });
};
`;

function executeDownload({ sourceEvent = event, eventText, listText = '', pages = [{ artifacts: [artifact] }], empty = false, listStatus = 200, downloadStatus = 200 }: DownloadOptions = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'cdcp sharepoint test '));

  try {
    const eventPath = join(directory, 'event.json');
    const githubEnv = join(directory, 'env');
    const calls = join(directory, 'calls');
    const preload = join(directory, 'fetch.mjs');
    writeFileSync(eventPath, eventText ?? JSON.stringify(sourceEvent));
    writeFileSync(githubEnv, '');
    writeFileSync(calls, '');
    writeFileSync(preload, fakeFetch);
    const result = spawnSync(process.execPath, ['--import', preload, script, 'download'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        ARTIFACT_PAGES: JSON.stringify(pages),
        DOWNLOAD_STATUS: String(downloadStatus),
        EMPTY_ARCHIVE: String(empty),
        FETCH_CALLS: calls,
        GH_TOKEN: 'github-token-canary',
        GITHUB_API_URL: 'https://api.github.test',
        GITHUB_ENV: githubEnv,
        GITHUB_EVENT_PATH: eventPath,
        GITHUB_REPOSITORY: 'org/repo',
        LIST_STATUS: String(listStatus),
        LIST_TEXT: listText,
        RUNNER_TEMP: directory,
      },
    });
    const published = readFileSync(githubEnv, 'utf8');
    const archivePath = published.match(/^REPORT_ARCHIVE_PATH=(.+)$/m)?.[1];
    return {
      ...result,
      published,
      calls: readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean),
      archive: archivePath && result.status === 0 ? readFileSync(archivePath, 'utf8') : undefined,
      reportDirectories: readdirSync(directory).filter((name) => name.startsWith('cdcp-sharepoint-reports-')),
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test.each([{ workflow_run: { ...event.workflow_run, id: '42' } }, { workflow_run: { ...event.workflow_run, run_attempt: 0 } }, { workflow_run: null }])('rejects malformed source run data before fetching', (sourceEvent) => {
  const result = executeDownload({ sourceEvent });
  assert.equal(result.status, 1);
  assert.deepEqual(result.calls, []);
  assert.match(result.stderr, /valid release tag, run ID, and attempt/);
});

test.each([{}, { artifacts: null }, { artifacts: [{ ...artifact, id: '123' }] }, { artifacts: [{ ...artifact, expired: 'false' }] }])('rejects malformed artifact API data', (page) => {
  const result = executeDownload({ pages: [page] });
  assert.equal(result.status, 1);
  assert.equal(result.calls.length, 1);
  assert.match(result.stderr, /invalid data/);
});

function executeUpload({
  failSummary = false,
  missingOpenSsl = false,
  certificate = defaultPfx.pfxBase64,
  password,
  emptyArchive = false,
  archiveSize,
  missingCredential = false,
  tenantId = 'tenant-canary',
  siteUrl = 'https://sharepoint.test/sites/CDCP',
  folder = '/sites/CDCP/Shared Documents/Test reports',
  drivesPages,
  failStep,
  graphToken = 'graph-access-token-canary',
  uploadSessionUrl,
}: UploadOptions = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'cdcp sharepoint upload test '));

  try {
    const httpCalls = join(directory, 'http-calls');
    const summary = join(directory, 'summary');
    const archive = join(directory, 'v1.2.3.zip');
    const preload = join(directory, 'preload.mjs');

    for (const path of [httpCalls, summary]) {
      writeFileSync(path, '');
    }

    writeFileSync(archive, emptyArchive ? '' : archiveSize ? Buffer.alloc(archiveSize, 0x61) : 'zip-content');

    const defaultDrivesPages = [
      {
        value: [
          { id: 'drive-other', webUrl: 'https://sharepoint.test/sites/CDCP/SiteAssets' },
          { id: 'drive-shared', webUrl: 'https://sharepoint.test/sites/CDCP/Shared%20Documents' },
        ],
      },
    ];

    writeFileSync(
      preload,
      `
    import fs from 'node:fs';
    import fsp from 'node:fs/promises';
    import { syncBuiltinESMExports } from 'node:module';
    const appendFile = fsp.appendFile;
    fsp.appendFile = async (path, ...args) => {
      if (process.env.FAIL_SUMMARY === 'true' && path === process.env.GITHUB_STEP_SUMMARY) {
        throw new Error(process.env.SECRET_CANARY);
      }
      return await appendFile(path, ...args);
    };
    syncBuiltinESMExports();

    let drivePageIndex = 0;
    const drivesPages = JSON.parse(process.env.DRIVES_PAGES);
    globalThis.fetch = async (url, init = {}) => {
      const target = String(url);
      const method = init.method || 'GET';
      const headers = new Headers(init.headers || {});
      const isBuffer = Buffer.isBuffer(init.body) || init.body instanceof Uint8Array;
      const bodyLength = isBuffer ? init.body.byteLength : typeof init.body === 'string' ? Buffer.byteLength(init.body) : 0;
      const bodyText = typeof init.body === 'string' ? init.body : null;
      fs.appendFileSync(process.env.HTTP_CALLS, JSON.stringify({
        url: target,
        method,
        redirect: init.redirect ?? null,
        authorization: headers.get('authorization'),
        contentRange: headers.get('content-range'),
        bodyLength,
        bodyText,
      }) + '\\n');

      const fail = process.env.FAIL_STEP;
      const sessionUrl = process.env.UPLOAD_SESSION_URL;
      const graphError = JSON.stringify({ error: { message: 'Denied for ' + process.env.SECRET_CANARY + ' encoded ' + encodeURIComponent(process.env.SECRET_CANARY) + ' token ' + process.env.GRAPH_TOKEN + ' url ' + sessionUrl } });

      if (target.startsWith('https://login.microsoftonline.com/')) {
        if (fail === 'token') {
          return new Response(JSON.stringify({ error: 'invalid_client', error_description: 'AADSTS700027 for ' + process.env.SECRET_CANARY + ' password ' + process.env.CLIENT_CERT_PFX_PASSWORD }), { status: 401 });
        }
        return new Response(JSON.stringify({ access_token: process.env.GRAPH_TOKEN, token_type: 'Bearer', expires_in: 3599 }), { status: 200 });
      }
      if (target.includes(':/createUploadSession')) {
        if (fail === 'session') return new Response(graphError, { status: 403 });
        return new Response(JSON.stringify({ uploadUrl: sessionUrl }), { status: 200 });
      }
      if (target === sessionUrl) {
        if (fail === 'chunk') return new Response(graphError, { status: 500 });
        return new Response(JSON.stringify({ id: 'uploaded-item' }), { status: 201 });
      }
      if (target.includes('/drives')) {
        if (fail === 'drives') return new Response(graphError, { status: 403 });
        const page = drivesPages[drivePageIndex++] ?? { value: [] };
        return new Response(JSON.stringify(page), { status: 200 });
      }
      if (target.includes('/sites/')) {
        if (fail === 'site') return new Response(graphError, { status: 403 });
        return new Response(JSON.stringify({ id: 'site-123' }), { status: 200 });
      }
      return new Response('unexpected', { status: 404 });
    };
    `,
    );
    const secretCanary = defaultSecretCanary;
    let sessionHost = 'sharepoint.test';

    try {
      sessionHost = new URL(siteUrl).host || sessionHost;
    } catch {
      // Invalid siteUrl tests fail before fetch is invoked.
    }

    const resolvedUploadSessionUrl = uploadSessionUrl ?? `https://${sessionHost}/upload/session/123?tempauth=v1.tempauth-canary`;
    const result = spawnSync(process.execPath, ['--import', preload, script, 'upload'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        CLIENT_CERT_PFX: certificate,
        CLIENT_CERT_PFX_PASSWORD: password ?? secretCanary,
        CLIENT_ID: missingCredential ? '' : secretCanary,
        DRIVES_PAGES: JSON.stringify(drivesPages ?? defaultDrivesPages),
        FAIL_STEP: failStep ?? '',
        FAIL_SUMMARY: String(failSummary),
        GH_TOKEN: secretCanary,
        GITHUB_STEP_SUMMARY: summary,
        GRAPH_TOKEN: graphToken,
        HTTP_CALLS: httpCalls,
        PATH: missingOpenSsl ? directory : (process.env['PATH'] ?? ''),
        REPORT_ARCHIVE_PATH: archive,
        SECRET_CANARY: secretCanary,
        SHAREPOINT_SITE_URL: siteUrl,
        SHAREPOINT_TEST_REPORT_FOLDER: folder,
        TENANT_ID: tenantId,
        UPLOAD_SESSION_URL: resolvedUploadSessionUrl,
      },
    });
    return {
      ...result,
      httpCalls: readFileSync(httpCalls, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line): HttpCall => JSON.parse(line)),
      summary: readFileSync(summary, 'utf8'),
      archive,
      secretCanary,
      graphToken,
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('authenticates with RS256 certificate assertion and uploads via Microsoft Graph with explicit overwrite', () => {
  const result = executeUpload();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.httpCalls.length, 5);
  const [tokenCall, siteCall, drivesCall, sessionCall, chunkCall] = result.httpCalls;
  assert.ok(tokenCall && siteCall && drivesCall && sessionCall && chunkCall);

  assert.equal(tokenCall.method, 'POST');
  assert.equal(tokenCall.url, 'https://login.microsoftonline.com/tenant-canary/oauth2/v2.0/token');
  const params = new URLSearchParams(tokenCall.bodyText ?? '');
  assert.equal(params.get('client_id'), result.secretCanary);
  assert.equal(params.get('scope'), 'https://graph.microsoft.com/.default');
  assert.equal(params.get('grant_type'), 'client_credentials');
  assert.equal(params.get('client_assertion_type'), 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer');
  const assertion = params.get('client_assertion') ?? '';
  const [encodedHeader, encodedPayload, encodedSig] = assertion.split('.');
  assert.ok(encodedHeader && encodedPayload && encodedSig);
  const header = JSON.parse(Buffer.from(encodedHeader, 'base64url').toString('utf8')) as Record<string, unknown>;
  const payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as Record<string, unknown>;
  assert.deepEqual(header, { alg: 'RS256', typ: 'JWT', x5t: defaultPfx.x5t });
  assert.equal(payload['aud'], tokenCall.url);
  assert.equal(payload['iss'], result.secretCanary);
  assert.equal(payload['sub'], result.secretCanary);
  assert.equal(typeof payload['jti'], 'string');
  assert.equal(verify('RSA-SHA256', Buffer.from(`${encodedHeader}.${encodedPayload}`), defaultPfx.certificate.publicKey, Buffer.from(encodedSig, 'base64url')), true);

  assert.equal(siteCall.url, 'https://graph.microsoft.com/v1.0/sites/sharepoint.test:/sites/CDCP?$select=id');
  assert.equal(siteCall.authorization, `Bearer ${result.graphToken}`);
  assert.equal(drivesCall.url, 'https://graph.microsoft.com/v1.0/sites/site-123/drives?$select=id,webUrl');
  assert.equal(sessionCall.method, 'POST');
  assert.equal(sessionCall.url, 'https://graph.microsoft.com/v1.0/sites/site-123/drives/drive-shared/root:/Test%20reports/v1.2.3.zip:/createUploadSession');
  assert.deepEqual(JSON.parse(sessionCall.bodyText ?? ''), { item: { '@microsoft.graph.conflictBehavior': 'replace' } });
  assert.equal(chunkCall.method, 'PUT');
  assert.equal(chunkCall.url, 'https://sharepoint.test/upload/session/123?tempauth=v1.tempauth-canary');
  assert.equal(chunkCall.authorization, null);
  assert.equal(chunkCall.contentRange, 'bytes 0-10/11');
  assert.equal(chunkCall.bodyLength, 11);

  for (const call of result.httpCalls) {
    assert.equal(call.redirect, 'error');
  }

  assert.equal(result.summary, 'Uploaded `v1.2.3.zip` to SharePoint.\n');
  assert.ok(!result.stdout.includes(result.secretCanary));
  assert.ok(!result.stderr.includes(result.secretCanary));
  assert.ok(!result.stdout.includes(result.graphToken));
  assert.ok(!result.stderr.includes(result.graphToken));
});

test('resolves site-relative, root, subsite, encoded, and case-mismatched paths with paginated drive lookup', () => {
  const siteRelative = executeUpload({
    siteUrl: 'https://014gc.sharepoint.com/sites/BU6282451/',
    folder: 'Shared Documents/CDCP/Test Results/',
    drivesPages: [
      { value: [{ id: 'drive-1', webUrl: 'https://014gc.sharepoint.com/sites/BU6282451/SiteAssets' }], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/sites/site-123/drives?$skiptoken=page2' },
      { value: [{ id: 'drive-2', webUrl: 'https://014gc.sharepoint.com/sites/bu6282451/shared%20documents' }] },
    ],
  });
  assert.equal(siteRelative.status, 0, siteRelative.stderr);
  assert.equal(siteRelative.httpCalls[1]?.url, 'https://graph.microsoft.com/v1.0/sites/014gc.sharepoint.com:/sites/BU6282451?$select=id');
  assert.equal(siteRelative.httpCalls[3]?.url, 'https://graph.microsoft.com/v1.0/sites/site-123/drives?$skiptoken=page2');
  assert.equal(siteRelative.httpCalls[4]?.url, 'https://graph.microsoft.com/v1.0/sites/site-123/drives/drive-2/root:/CDCP/Test%20Results/v1.2.3.zip:/createUploadSession');

  const rootSite = executeUpload({
    siteUrl: 'https://sharepoint.test/',
    folder: '/Shared Documents/Reports #1?v=2&a=100%',
    drivesPages: [{ value: [{ id: 'drive-root', webUrl: 'https://sharepoint.test/Shared%20Documents' }] }],
  });
  assert.equal(rootSite.status, 0, rootSite.stderr);
  assert.equal(rootSite.httpCalls[1]?.url, 'https://graph.microsoft.com/v1.0/sites/sharepoint.test?$select=id');
  assert.equal(rootSite.httpCalls[3]?.url, 'https://graph.microsoft.com/v1.0/sites/site-123/drives/drive-root/root:/Reports%20%231%3Fv%3D2%26a%3D100%25/v1.2.3.zip:/createUploadSession');

  const encodedSubsite = executeUpload({
    siteUrl: 'https://sharepoint.test/sites/My%20Site/SubSite',
    folder: '/sites/my site/subsite/Shared Documents/Nested',
    drivesPages: [{ value: [{ id: 'drive-sub', webUrl: 'https://sharepoint.test/sites/My%20Site/SubSite/Shared%20Documents' }] }],
  });
  assert.equal(encodedSubsite.status, 0, encodedSubsite.stderr);
  assert.equal(encodedSubsite.httpCalls[1]?.url, 'https://graph.microsoft.com/v1.0/sites/sharepoint.test:/sites/My%20Site/SubSite?$select=id');
  assert.equal(encodedSubsite.httpCalls[3]?.url, 'https://graph.microsoft.com/v1.0/sites/site-123/drives/drive-sub/root:/Nested/v1.2.3.zip:/createUploadSession');
});

test('uploads archives larger than one 10 MiB chunk in multiple Content-Range fragments', () => {
  const chunkSize = 32 * 320 * 1024;
  const totalSize = chunkSize + 5;
  const result = executeUpload({ archiveSize: totalSize });
  assert.equal(result.status, 0, result.stderr);
  const putCalls = result.httpCalls.filter((call) => call.method === 'PUT');
  assert.equal(putCalls.length, 2);
  const [firstChunk, secondChunk] = putCalls;
  assert.ok(firstChunk && secondChunk);
  assert.equal(firstChunk.contentRange, `bytes 0-${chunkSize - 1}/${totalSize}`);
  assert.equal(firstChunk.bodyLength, chunkSize);
  assert.equal(firstChunk.authorization, null);
  assert.equal(secondChunk.contentRange, `bytes ${chunkSize}-${totalSize - 1}/${totalSize}`);
  assert.equal(secondChunk.bodyLength, 5);
  assert.equal(secondChunk.authorization, null);
});

test.each<['token' | 'site' | 'drives' | 'session' | 'chunk', RegExp]>([
  ['token', /Microsoft Entra authentication failed\. \(HTTP 401: AADSTS700027 for \[REDACTED\] password \[REDACTED\]\)/],
  ['site', /Resolving SharePoint site failed\. \(HTTP 403: Denied for \[REDACTED\] encoded \[REDACTED\] token \[REDACTED\]/],
  ['drives', /Listing SharePoint document libraries failed\. \(HTTP 403/],
  ['session', /Creating SharePoint upload session failed\. \(HTTP 403/],
  ['chunk', /SharePoint test-report upload failed\. \(HTTP 500/],
])('redacts secrets on Microsoft Entra / Graph %s failure', (failStep, reason) => {
  const result = executeUpload({ failStep });
  assert.equal(result.status, 1);
  assert.equal(result.summary, '');
  assert.match(result.stderr, reason);
  assert.ok(!result.stderr.includes(result.secretCanary));
  assert.ok(!result.stderr.includes(encodeURIComponent(result.secretCanary)));
  assert.ok(!result.stderr.includes(result.graphToken));
  assert.ok(!result.stderr.includes('tempauth-canary'));
});

test('rejects off-host upload session URLs without uploading archive bytes', () => {
  const result = executeUpload({ uploadSessionUrl: 'https://evil.example/upload/session/123?tempauth=v1.tempauth-canary' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /invalid upload URL/);
  assert.ok(!result.httpCalls.some((call) => call.method === 'PUT'));
  assert.ok(!result.stderr.includes('tempauth-canary'));
});

test('handles missing openssl executable and wrong certificate password without leaking secrets', () => {
  const missing = executeUpload({ missingOpenSsl: true });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /certificate decryption failed/);
  assert.equal(missing.httpCalls.length, 0);
  assert.ok(!missing.stderr.includes(missing.secretCanary));

  const wrongPassword = executeUpload({ password: 'wrong-password-canary' });
  assert.equal(wrongPassword.status, 1);
  assert.match(wrongPassword.stderr, /certificate decryption failed/);
  assert.equal(wrongPassword.httpCalls.length, 0);
  assert.ok(!wrongPassword.stderr.includes('wrong-password-canary'));
});

test('reports summary publication failure after uploading', () => {
  const result = executeUpload({ failSummary: true });
  assert.equal(result.status, 1);
  assert.equal(result.summary, '');
  assert.equal(result.httpCalls.length, 5);
  assert.ok(!result.stderr.includes(result.secretCanary));
});

test('decrypts PFX certificates with leading-dash passwords and multiline base64 without printing secrets', () => {
  const multiline = `${dashPasswordPfx.pfxBase64.slice(0, 64)}\r\n${dashPasswordPfx.pfxBase64.slice(64)}\n`;
  const result = executeUpload({ certificate: multiline, password: '-dash-password' });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!result.stdout.includes('-dash-password'));
  assert.ok(!result.stderr.includes('-dash-password'));
});

test.each([
  { certificate: 'not base64!' },
  { emptyArchive: true },
  { missingCredential: true },
  { tenantId: '../invalid' },
  { siteUrl: 'http://sharepoint.test/sites/CDCP' },
  { siteUrl: 'not-a-url' },
  { siteUrl: 'https://user:pass@sharepoint.test/sites/CDCP' },
  { siteUrl: 'https://sharepoint.test/sites/CDCP?a=1' },
  { siteUrl: 'https://sharepoint.test/sites/CDCP#frag' },
  { folder: '/' },
  { folder: '/sites/CDCP' },
  { folder: '/sites/CDCP/' },
  { folder: '/sites/OTHER/Shared Documents' },
  { folder: 'Shared Documents/./Test' },
  { folder: 'Shared Documents/../Other' },
])('rejects invalid upload inputs before making network requests', (options) => {
  const result = executeUpload(options);
  assert.equal(result.status, 1);
  assert.deepEqual(result.httpCalls, []);
  assert.equal(result.summary, '');
});

test('keeps credentials step-scoped and cancellation cleanup available without container tools or runtime installs', () => {
  assert.ok(!/\bdocker\b|container|M365_CLI_IMAGE/i.test(workflow));
  assert.match(workflow, /uses: \.\/\.github\/actions\/setup-pnpm\n        with:\n          install: 'false'/);
  assert.ok(!workflow.includes('actions/setup-node'));
  assert.match(workflow, /command -v openssl/);
  assert.match(workflow, /persist-credentials: false\n          ref: \$\{\{ github\.event\.repository\.default_branch \}\}/);
  assert.equal((workflow.match(/steps\.vault\.outputs\./g) ?? []).length, 3);
  assert.match(workflow, /exportEnv: false\n          exportToken: false/);
  assert.match(workflow, /run: node \.github\/scripts\/upload-prod-test-results-sharepoint\.ts download/);
  assert.match(workflow, /run: node \.github\/scripts\/upload-prod-test-results-sharepoint\.ts upload/);
  assert.match(workflow, /if: \$\{\{ always\(\) && env\.REPORT_DIRECTORY != '' \}\}/);
  assert.match(workflow, /run: node \.github\/scripts\/upload-prod-test-results-sharepoint\.ts cleanup/);
  assert.ok(!workflow.includes('rm -rf'));
});

test('validates destination configuration before checkout and toolchain setup', () => {
  const validation = workflow.indexOf('- name: Validate SharePoint destination');
  const checkout = workflow.indexOf('- name: Checkout trusted workflow scripts and workspace');
  const setup = workflow.indexOf('- name: Setup Node.js toolchain');
  assert.ok(validation >= 0);
  assert.ok(validation < checkout);
  assert.ok(checkout < setup);
});

function executeCleanup({ reportPath, failReport = false, missing = false, symlink = false }: { reportPath?: string; failReport?: boolean; missing?: boolean; symlink?: boolean } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'cdcp cleanup test '));
  const outside = mkdtempSync(join(tmpdir(), 'cdcp cleanup outside '));

  try {
    const reports = mkdtempSync(join(directory, 'cdcp-sharepoint-reports-'));
    const sentinel = join(outside, 'keep');
    writeFileSync(sentinel, 'private-canary@example.test');

    if (symlink) {
      rmSync(reports, { recursive: true });
      symlinkSync(outside, reports);
    }

    const preload = join(directory, 'cleanup.mjs');
    writeFileSync(
      preload,
      `
      import fs from 'node:fs/promises';
      import { syncBuiltinESMExports } from 'node:module';
      const remove = fs.rm;
      fs.rm = async (path, options) => {
        if (path === process.env.REPORT_DIRECTORY) throw new Error('private-canary@example.test');
        return await remove(path, options);
      };
      syncBuiltinESMExports();
    `,
    );
    const args = failReport ? ['--import', preload, script, 'cleanup'] : [script, 'cleanup'];
    const result = spawnSync(process.execPath, args, {
      encoding: 'utf8',
      env: {
        ...process.env,
        RUNNER_TEMP: directory,
        REPORT_DIRECTORY: missing ? '' : reportPath === 'outside' ? outside : reportPath === 'root' ? directory : (reportPath ?? reports),
      },
    });
    return {
      ...result,
      reportsExist: existsSync(reports),
      outsideExists: existsSync(sentinel),
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
}

test('cleanup mode removes the published report directory without credentials', () => {
  const result = executeCleanup();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.reportsExist, false);
  assert.equal(result.outsideExists, true);
});

test('cleanup mode accepts missing directory variables before any temporary state exists', () => {
  const result = executeCleanup({ missing: true });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.reportsExist, true);
});

test.each(['outside', 'root', 'cdcp-sharepoint-reports-invalid'])('cleanup refuses invalid directory %s', (reportPath) => {
  const result = executeCleanup({ reportPath });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Refusing invalid cleanup directory \(REPORT_DIRECTORY\)/);
  assert.equal(result.outsideExists, true);
});

test('cleanup reports directory removal failure without leaking error details', () => {
  const result = executeCleanup({ failReport: true });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Temporary directory cleanup failed \(REPORT_DIRECTORY\)/);
  assert.equal(result.reportsExist, true);
  assert.ok(!result.stderr.includes('private-canary@example.test'));
});

test('cleanup removes a report symlink without deleting its target', () => {
  const result = executeCleanup({ symlink: true });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.reportsExist, false);
  assert.equal(result.outsideExists, true);
});
test('downloads only the exact source attempt artifact and names the archive after its release tag', () => {
  const result = executeDownload({ pages: [{ artifacts: [{ ...artifact, name: 'test-reports-42-2' }, artifact] }] });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.archive, 'zip-content');
  assert.equal(result.reportDirectories.length, 1);
  assert.match(result.published, /REPORT_ARCHIVE_PATH=.+\/v1\.2\.3-rc\.1\.zip\n/);
  assert.deepEqual(result.calls, ['https://api.github.test/repos/org/repo/actions/runs/42/artifacts?per_page=100&page=1', 'https://api.github.test/repos/org/repo/actions/artifacts/123/zip']);
});

test('paginates beyond a full artifact page', () => {
  const result = executeDownload({ pages: [{ artifacts: Array.from({ length: 100 }, () => ({ ...artifact, name: 'other' })) }, { artifacts: [artifact] }] });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.calls.length, 3);
  const secondPage = result.calls[1];
  assert.ok(secondPage);
  assert.match(secondPage, /page=2$/);
});

test.each<[string, (typeof artifact)[]]>([
  ['missing', []],
  ['expired', [{ ...artifact, expired: true }]],
  ['duplicate', [artifact, artifact]],
  ['wrong attempt', [{ ...artifact, name: 'test-reports-42-2' }]],
])('rejects %s source reports without downloading', (_label, artifacts) => {
  const result = executeDownload({ pages: [{ artifacts }] });
  assert.equal(result.status, 1);
  assert.equal(result.calls.length, 1);
  assert.equal(result.published, '');
});

test.each(['main', '../v1.2.3', 'v1.2', 'v1.2.3\ninjected'])('rejects invalid release tag %s before fetching', (head_branch) => {
  const result = executeDownload({ sourceEvent: { workflow_run: { ...event.workflow_run, head_branch } } });
  assert.equal(result.status, 1);
  assert.deepEqual(result.calls, []);
});

test('rejects zero-byte archives after publishing their cleanup path', () => {
  const result = executeDownload({ empty: true });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /empty/);
  assert.match(result.published, /REPORT_DIRECTORY=/);
  assert.deepEqual(result.reportDirectories, []);
});

test.each([{ listStatus: 403 }, { downloadStatus: 410 }])('fails on artifact API errors', (options) => {
  const result = executeDownload(options);
  assert.equal(result.status, 1);
  assert.ok(!result.stdout.includes('github-token-canary'));
  assert.ok(!result.stderr.includes('github-token-canary'));
  assert.deepEqual(result.reportDirectories, []);
});

test.each<[DownloadOptions, RegExp]>([
  [{ eventText: '{invalid' }, /Originating run contains invalid JSON/],
  [{ listText: '{invalid' }, /Artifact listing contains invalid JSON/],
])('reports malformed external JSON without printing its contents', (options, reason) => {
  const result = executeDownload(options);
  assert.equal(result.status, 1);
  assert.match(result.stderr, reason);
  assert.ok(!result.stderr.includes('{invalid'));
});

test('preserves the non-fork prerequisite and source-run eligibility', () => {
  assert.match(workflow, /check-repository:\n    if: \$\{\{ github\.event\.repository\.fork != true \}\}\n    runs-on: ubuntu-latest\n    permissions: \{\}/);
  assert.match(workflow, /upload-reports:\n    needs: check-repository/);
  const match = workflow.match(/if: >-\n([\s\S]*?)    runs-on: arc-runners-dshp-prod/);
  assert.ok(match?.[1]);
  const expression = match[1].trim().slice(3, -2);
  const eligible = (run: typeof event.workflow_run, fork: boolean | undefined, gate = 'success'): boolean => gate === 'success' && fork !== true && runInNewContext(expression, { github: { event: { workflow_run: run }, repository: 'org/repo' } });

  for (const fork of [false, undefined]) {
    for (const sourceEvent of ['push', 'workflow_dispatch']) {
      assert.equal(eligible({ ...event.workflow_run, event: sourceEvent }, fork), true);
    }
  }

  assert.equal(eligible(event.workflow_run, true), false);

  for (const gate of ['skipped', 'failure', 'cancelled']) {
    assert.equal(eligible(event.workflow_run, false, gate), false);
  }

  for (const conclusion of ['failure', 'cancelled', 'skipped']) {
    assert.equal(eligible({ ...event.workflow_run, conclusion }, false), false);
  }

  assert.equal(eligible({ ...event.workflow_run, event: 'pull_request' }, false), false);
  assert.equal(eligible({ ...event.workflow_run, head_repository: { full_name: 'fork/repo' } }, false), false);
});
