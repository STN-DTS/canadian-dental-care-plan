import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'vitest';

type VulnerabilityFixture = {
  VulnerabilityID: string;
  PkgName: string;
  InstalledVersion: string;
  FixedVersion?: string;
  Severity?: string;
  Title?: string;
  PrimaryURL?: string;
};

type ScanResultFixture = {
  Target: string;
  Class?: string;
  Type: string;
  Vulnerabilities: VulnerabilityFixture[];
};

const actionDirectory = fileURLToPath(new URL('.', import.meta.url));
const action = readFileSync(new URL('./action.yaml', import.meta.url), 'utf8');
const stepStart = action.indexOf('    - name: Scan image with Trivy\n');
assert.notEqual(stepStart, -1, 'Trivy scan step not found');
const stepEnd = action.indexOf('\n    - name:', stepStart + 1);
assert.notEqual(stepEnd, -1, 'End of Trivy scan step not found');
const step = action.slice(stepStart, stepEnd);
const runMarker = '      run: |\n';
const runStart = step.indexOf(runMarker);
assert.notEqual(runStart, -1, 'Trivy scan script not found');
const scanScript = step.slice(runStart + runMarker.length).replace(/^ {8}/gm, '');

const imageRef = 'registry.example/cdcp:test';
const trivyBinary = process.env['TRIVY_BIN'] ?? 'trivy';
const hasTrivy = process.env['TRIVY_BIN'] !== undefined || spawnSync(trivyBinary, ['--version'], { stdio: 'ignore' }).status === 0;
const fakeTrivy = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const outputIndex = args.indexOf('--output');
if (outputIndex === -1 || !args[outputIndex + 1]) {
  console.error('Missing Trivy output path');
  process.exit(1);
}
const output = args[outputIndex + 1];
if (output.endsWith('.md')) {
  fs.copyFileSync(process.env.MARKDOWN_FIXTURE, output);
} else {
  fs.writeFileSync(output, '{}');
}
`;

function runScan(markdown: string): string {
  const directory = mkdtempSync(join(tmpdir(), 'cdcp-trivy-summary.'));

  try {
    const fixture = join(directory, 'fixture.md');
    const summary = join(directory, 'summary.md');
    writeFileSync(fixture, markdown);
    writeFileSync(summary, 'Existing summary\n\n');
    writeFileSync(join(directory, 'trivy'), fakeTrivy, { mode: 0o700 });

    const result = spawnSync('bash', ['-c', scanScript], {
      encoding: 'utf8',
      env: {
        ...process.env,
        CACHE_DIR: join(directory, 'cache'),
        GITHUB_ACTION_PATH: actionDirectory,
        GITHUB_STEP_SUMMARY: summary,
        IMAGE_REF: imageRef,
        MARKDOWN_FIXTURE: fixture,
        PATH: `${directory}${delimiter}${process.env['PATH']}`,
        REPORT_BASE: join(directory, 'trivy report'),
        RUNNER_TEMP: directory,
        UPLOAD_SARIF: 'true',
      },
    });
    assert.equal(result.status, 0, result.stderr);
    return readFileSync(summary, 'utf8');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('places the rendered Markdown report in an expandable section', () => {
  const markdown = [
    '| Critical | High |',
    '| ---: | ---: |',
    '| 0 | 1 |',
    '',
    '### `package-lock.json` (npm)',
    '',
    '**Total:** 1 (HIGH: 1)',
    '',
    '| Library | Vulnerability | Severity | Installed Version | Fixed Version | Title |',
    '| --- | --- | --- | --- | --- | --- |',
    '| `example` | [CVE-2026-1234](https://example.test/CVE-2026-1234) | HIGH | `1.0.0` | 1.0.1 | Example vulnerability |',
  ].join('\n');

  assert.equal(
    runScan(markdown),
    `Existing summary

## Trivy vulnerability scan

| Field | Value |
| --- | --- |
| Image | \`${imageRef}\` |

<details>
<summary>View Trivy results</summary>

${markdown}

</details>

`,
  );
});

test('reports an empty Markdown report without an empty expandable section', () => {
  const summary = runScan('');
  assert.ok(summary.includes('Trivy Markdown report is empty. Download the Trivy HTML report artifact'));
  assert.ok(!summary.includes('<details>'));
});

test('includes reports up to the byte limit and omits larger reports', () => {
  const report = '\u00e9'.repeat(131072);
  const atLimit = runScan(report);
  assert.ok(atLimit.includes(report));
  assert.ok(atLimit.includes('<details>'));
  assert.ok(atLimit.includes('</details>'));

  const aboveLimit = runScan(`${report}x`);
  assert.ok(aboveLimit.includes('Trivy Markdown summary exceeded 262144 bytes (262145 bytes) and was omitted.'));
  assert.ok(aboveLimit.includes('Download the Trivy HTML report artifact'));
  assert.ok(!aboveLimit.includes('<details>'));
  assert.ok(!aboveLimit.includes(report));
});

function renderReport(results: ScanResultFixture[]): string {
  const directory = mkdtempSync(join(tmpdir(), 'cdcp-trivy-template.'));

  try {
    const fixture = join(directory, 'report.json');
    const template = fileURLToPath(new URL('./trivy-markdown.tpl', import.meta.url));
    writeFileSync(fixture, JSON.stringify({ SchemaVersion: 2, ArtifactName: 'fixture', ArtifactType: 'container_image', Results: results }));

    const result = spawnSync(trivyBinary, ['convert', '--quiet', '--config', '', '--cache-dir', join(directory, 'cache'), '--format', 'template', '--template', `@${template}`, fixture], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe.skipIf(!hasTrivy)('Trivy Markdown template', () => {
  test('renders target totals and vulnerability tables with titles and links', () => {
    const markdown = renderReport([
      {
        Target: 'package-lock.json',
        Class: 'lang-pkgs',
        Type: 'npm',
        Vulnerabilities: [
          {
            VulnerabilityID: 'CVE-2022-0155',
            PkgName: 'follow-redirects',
            InstalledVersion: '1.14.6',
            FixedVersion: '1.14.7',
            Severity: 'HIGH',
            Title: 'Exposure of private personal information',
            PrimaryURL: 'https://avd.aquasec.com/nvd/cve-2022-0155',
          },
          {
            VulnerabilityID: 'CVE-2020-28469',
            PkgName: 'glob-parent',
            InstalledVersion: '3.1.0',
            FixedVersion: '5.1.2',
            Severity: 'CRITICAL',
            Title: 'Regex | denial\nof `service` <tag>',
            PrimaryURL: 'https://avd.aquasec.com/nvd/cve-2020-28469',
          },
        ],
      },
      {
        Target: 'another-lock.json',
        Type: '',
        Vulnerabilities: [{ VulnerabilityID: 'GHSA-example', PkgName: 'other', InstalledVersion: '2.0.0', PrimaryURL: 'not-a-url' }],
      },
      { Target: 'empty-lock.json', Type: 'npm', Vulnerabilities: [] },
    ]);

    assert.ok(markdown.includes('| 1 | 1 | 0 | 0 | 1 | 3 |\n\n### `package-lock.json` (npm)\n\n**Total:** 2 (CRITICAL: 1, HIGH: 1)'));
    assert.ok(
      markdown.includes(
        '| Library | Vulnerability | Severity | Installed Version | Fixed Version | Title |\n' +
          '| --- | --- | --- | --- | --- | --- |\n' +
          '| `follow-redirects` | [CVE-2022-0155](https://avd.aquasec.com/nvd/cve-2022-0155) | HIGH | `1.14.6` | 1.14.7 | Exposure of private personal information |',
      ),
    );
    assert.ok(markdown.includes('Regex \\| denial of \\`service\\` &lt;tag&gt; |\n\n### `another-lock.json`\n\n**Total:** 1 (UNKNOWN: 1)'));
    assert.ok(markdown.includes('| `other` | GHSA-example | UNKNOWN | `2.0.0` | - | - |'));
    assert.ok(!markdown.includes('empty-lock.json'));
  });
});
