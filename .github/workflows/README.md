# GitHub workflows

CI validation, image publication, GitOps deployment, and reporting for the Canadian Dental Care Plan.

## Workflow summary

| Workflow                                                                             | Triggers                                                                     | Purpose                                                                                                                                                  |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [pr-checks.yaml](pr-checks.yaml)                                                     | PRs targeting `main` or `release/**`; manual; reusable                       | Check formatting, root types, root lint, and root unit tests for every PR. Run frontend tests and build an unpublished image when relevant files change. |
| [build-publish-main-nonprod.yaml](build-publish-main-nonprod.yaml)                   | Pushes to `main`; manual; reusable, all restricted to `main`                 | Test, scan, publish, and sign nonprod images. Promote `latest` and restart dev/int1 deployments.                                                         |
| [build-publish-release-nonprod.yaml](build-publish-release-nonprod.yaml)             | Pushes to `release/v*`; manual; reusable, all restricted to release branches | Test, scan, publish, and sign nonprod release candidate images. Promote RC aliases without restarting dev/int1 deployments.                              |
| [gitops-main-nonprod.yaml](gitops-main-nonprod.yaml)                                 | GitOps pushes to `main`; manual; reusable, all restricted to `main`          | Monitor `gitops/nonprod` on `main` and apply selected Kustomizations to the nonprod AKS cluster.                                                         |
| [gitops-main-prod.yaml](gitops-main-prod.yaml)                                       | GitOps pushes to `main`; manual; reusable, all restricted to `main`          | Apply the production root Kustomization to the prod AKS cluster.                                                                                         |
| [build-publish-tag-nonprod.yaml](build-publish-tag-nonprod.yaml)                     | Pushes of `v*` tags; manual                                                  | Test, scan, publish, and sign release-tagged images in nonprod ACR.                                                                                      |
| [build-publish-tag-prod.yaml](build-publish-tag-prod.yaml)                           | Pushes of `v*` tags; manual                                                  | Test, scan, publish, and sign release-tagged images in PROD ACR.                                                                                         |
| [nightly-e2e.yaml](nightly-e2e.yaml)                                                 | Daily at 00:00 UTC; manual                                                   | Build the frontend, run all Chromium end-to-end suites, and retain Playwright reports.                                                                   |
| [upload-prod-test-results-sharepoint.yaml](upload-prod-test-results-sharepoint.yaml) | Successful PROD tag workflow completion                                      | Upload the exact source run's test reports to SharePoint as `<release-tag>.zip`.                                                                         |

Tag publishing workflows validate `vX.Y.Z` with an optional suffix. Manual runs
must select a release-tag ref; branch refs are rejected. Pushing a matching tag
triggers both nonprod and PROD publication.

Frontend jobs in PR and the main nonprod workflow use change detection. The
release nonprod workflow always tests and publishes eligible `release/v*` runs.

PR checks run repository-wide formatting, root TypeScript checking, root
linting, and the Vitest `root` project in the `check-workspace` job after
the non-fork `check-repository` gate.
PR jobs use their job IDs as check names, preserving the required
`build-frontend` and `test-frontend` checks. The workspace job runs for all changes,
including documentation, GitOps, and infrastructure. Frontend testing runs
separately. Publishing workflows do not repeat root typechecking or linting.
Both nonprod branch workflows check frontend formatting in `test-frontend`.
The main workflow uses the push path filters below.

In both tag publishing workflows, `test-frontend` depends on `check-repository`,
and `build-frontend` depends on both jobs. The test job validates the release tag
before checkout or dependency installation. It then checks repository formatting
and frontend types and lint, runs unit tests, builds the application, and runs
end-to-end tests. These steps share one setup and dependency installation.
The build job reads the validated version from
`needs.test-frontend.outputs.version`. Formatting failures stop subsequent tests.
The test job must pass before image publishing can run.

Workflows that require pnpm use the local
[`setup-pnpm` composite action](../actions/setup-pnpm/action.yaml) after checkout.
It wraps the SHA-pinned `pnpm/setup` action, which reads Node.js and pnpm versions
from the root `devEngines.runtime` and `packageManager` fields, respectively.
The composite action installs workspace dependencies with the required lockfile
and caches the pnpm store by lockfile. The optional `install` input defaults to
`'true'`. Set `install: false` to set up the toolchain without installing workspace
dependencies. Existing callers omit this input and continue to install dependencies.
Setup policy and the upstream action pin are maintained in one place.
Changes to the composite action also enable frontend validation in PR checks
and trigger frontend jobs in the main nonprod workflow.
The SharePoint report-upload job uses the same composite action to install the
workspace-pinned Microsoft 365 CLI from the root lockfile.
Workflows check out the repository before setting up Node.js; `workflow_run`
consumers use the trusted default branch.

Node jobs install dependencies from the repository root using the shared pnpm
workspace and lockfile. Frontend unit tests use the root
`pnpm run test:unit:coverage --project frontend` command for the nested frontend
Vitest projects; reports remain in `frontend/coverage/`.
Frontend application commands also run from the root and
select the package with `pnpm --filter @cdcp-rcsd/frontend run <script>`;
Playwright installation uses `pnpm --filter @cdcp-rcsd/frontend exec playwright`.
Container builds use the repository root as their context; the root
`.dockerignore` includes only workspace manifests and frontend build inputs.
Changes to root package, lockfile, workspace, formatter, shared linter, Vitest, or Docker
context configuration also enable frontend validation and builds. The root
`tsconfig.json` configures only root tooling and does not trigger frontend jobs.
The PR root check validates it on every run. Root lint steps use `pnpm run lint`,
which selects the root config and excludes frontend files. Frontend typechecking
generates React Router types before frontend linting runs. Nightly E2E, GitOps,
dependency automation, and report-upload workflows do not repeat these checks.

### Nightly end-to-end testing

The nightly workflow builds once and runs the default suite followed by the
error-correlation and short-TTL session-storage configurations. All suites run
even if an earlier suite fails; setup failures and cancellation stop the run.
Each suite writes a separate HTML report under `frontend/playwright-report/`.
Reports and test results are uploaded together for seven days after completed
test runs. When adding a configuration under `frontend/e2e/`, include it in
the nightly workflow.

### Nonprod branch guards

[build-publish-main-nonprod.yaml](build-publish-main-nonprod.yaml) starts for
every push to `main`. For these pushes, the `detect-changes` job
enables frontend testing and publishing only when the push changes at least one
of the paths in its `dorny/paths-filter` list (frontend sources, root workspace
configuration, `.dockerignore`, this workflow, and the local actions it uses).
Other `main` pushes finish after the lightweight gate and change-detection jobs.
Update that list when adding or removing a local action used by the workflow.

Manual dispatches and reusable calls bypass path-based change detection.
Frontend testing and publishing require a `main` ref. Main runs smoke E2E tests
and uses the manual `version` input or defaults to `0.0.0` for image metadata.

[build-publish-release-nonprod.yaml](build-publish-release-nonprod.yaml) starts
for every push to `release/v*`, with no push path filter or change-detection job.
Release pushes enable frontend jobs even when no files changed, including branch
creation and force-pushes. Manual dispatches and reusable calls also require a
`release/v*` branch ref. Release runs full E2E tests and derives the image
version from the branch name. It publishes RC aliases after signing and
verification, without promoting `latest` or restarting dev/int1 deployments.
The new workflow has its own run-number sequence, which supplies the RC label.

Both workflows require successful version resolution and tests before publishing.
Version resolution runs as the first step of the image-build job, after frontend
tests and formatting succeed, before checkout or authentication.
All jobs remain dependent on the non-fork `check-repository` gate.

### Nonprod GitOps deployment

**GitOps operator (nonprod)**, defined in
[gitops-main-nonprod.yaml](gitops-main-nonprod.yaml), responds to pushes on `main`
that change `gitops/nonprod/**` or the workflow itself. It applies selected
Kustomizations to the nonprod AKS cluster using `kubectl apply --kustomize`.
It runs in response to workflow events, not as a continuous cluster reconciler.

All deployment runs must use `refs/heads/main`, including manual and reusable
runs. The prerequisite gate rejects other branches and tags. Fork repositories
skip the gate and all dependent jobs.

The Kubernetes environment overlays share one AKS cluster and the
`canada-dental-care-plan` namespace. They are not GitHub deployment environments
or separate clusters. The `shared` overlay provides common resources.

Environment targets are discovered from immediate subdirectories of
`gitops/nonprod/overlays` containing `kustomization.yaml`, `kustomization.yml`,
or `Kustomization`. Names must contain only lowercase letters, digits, and
hyphens. Non-overlay directories are ignored; `shared` is handled separately.
Change-detection filters are generated from these directories, so adding an
overlay does not require editing the workflow's target list or apply steps.

This workflow replaces TeamCity's **Synchronize all environments** job, which
already watches `gitops/nonprod/**` on the default branch and applies all
overlays, including `shared`, using `kubectl apply --kustomize ... --force`.
TeamCity is paused for this CI handoff; this is not a new manifest source-path
cutover.

Merging the workflow into `main` activates GitHub deployment.
The merge changes the workflow file, selecting shared resources and all
discovered environments for the first run. No separate activation flag is required.
Before merging, confirm GitHub's target settings and deployment credentials,
runner tools, Vault access, and AKS permissions. Confirm that no TeamCity build
is still running, and keep that job paused. GitHub's concurrency lock does not
coordinate with TeamCity.

Push deployments select targets as follows:

- Changes under an environment overlay select that environment only.
- Changes under `gitops/nonprod/base/**` select all discovered environment overlays.
- Changes to the shared overlay or its maintenance, reloader, or squid-proxy
  bases select shared deployment.
- Workflow changes, manual runs, reusable calls, and branch-creation pushes
  select shared resources and all discovered environments.

One deployment job uses one ARC runner, checkout, Vault fetch, and Azure login
for all selected overlays. Selected shared resources are applied first; a failure
there blocks environment steps. Skipping unchanged shared resources does not
block selected environments. Selected environments are applied in alphabetical
order by one Bash loop, with a collapsible log group for each overlay. An
environment failure does not stop the remaining selected environments, but the
job reports failure after all have been attempted.

The run's job summary lists Success or Failed for each attempted overlay,
including `shared`, and names failed environment overlays. Apply steps write
these results to `GITHUB_STEP_SUMMARY` before returning a failure. Detailed
kubectl output remains in the step logs and per-overlay log groups.

The complete deployment job has a 20-minute timeout. Reusing one runner avoids
repeated runner provisioning and authentication when the ARC pool effectively
processes jobs one at a time. Runs targeting the same cluster are serialized,
with up to 100 pending runs retained and no cancellation of active runs.

Vault supplies deployment credentials `SPN_ID` and `SPN_PASSWORD` from
`canada-dental-care-plan/data/SPN`. External Secrets Operator retrieves application
secrets through the cluster's `vault-backend` SecretStore; CI does not generate
application-secret files. The deployment job creates a private temporary Azure
configuration directory and kubeconfig file, shared by its apply steps.
Best-effort cleanup removes both;
forced runner termination can prevent cleanup.
The optional `debug` input prints tool versions and allowlisted GitHub and runner
context. It does not dump the full environment or print secret values.

This workflow does not deploy production. A successful live
GitHub deployment has not been verified; check the first run after the handoff.

### Production GitOps deployment

**GitOps operator (prod)**, defined in [gitops-main-prod.yaml](gitops-main-prod.yaml),
replaces TeamCity's **Synchronize `prod` environment** deployment. Pushes to `main`
that change `gitops/prod/**` or the workflow itself trigger an apply of the single
root Kustomization using `kubectl apply --kustomize ./gitops/prod/ --force`.
Manual and reusable runs also apply that Kustomization and must target `main`.
Fork repositories skip the prerequisite gate and dependent deployment job.

The job uses `arc-runners-dshp-prod`, has a 20-minute timeout, and shares a
cluster-keyed concurrency group across its triggers, retaining queued runs without
cancelling active deployments. It fetches only `SPN_ID` and `SPN_PASSWORD` from
`canada-dental-care-plan/data/SPN` in the production Vault instance. Application
Secrets remain managed by External Secrets Operator through `vault-backend`;
the workflow does not fetch application secrets or generate secret files.
ACR login is omitted because this workflow neither builds nor pushes images.

Azure configuration and kubeconfig are private temporary paths with best-effort
cleanup. Optional debug output is restricted to allowlisted context and tool
versions. The job summary reports apply success or failure; a successful apply
does not prove workload readiness or successful ExternalSecret reconciliation.

Before merging, configure `PROD_AKS_CLUSTER_NAME`, `PROD_AKS_RESOURCE_GROUP`,
`PROD_AZURE_SUBSCRIPTION_ID`, `AZURE_TENANT_ID`, and the `PROD_VAULT_*` secrets.
Verify Vault access, runner connectivity/tools, and service principal AKS permissions.
Pause the TeamCity production sync job and confirm no run is active. GitHub's lock
does not coordinate with TeamCity. Merging this workflow into `main` activates
production deployment. Live AKS deployment and workload health still
need verification; no live deployment was performed during implementation.

## Manual runs and retries

Run dispatch-enabled workflows from the Actions UI or GitHub CLI:

```bash
gh workflow run nightly-e2e.yaml
gh workflow run build-publish-main-nonprod.yaml --ref main -f version=1.2.3
gh workflow run build-publish-release-nonprod.yaml --ref release/v1.2.3
gh workflow run gitops-main-nonprod.yaml --ref main
gh workflow run gitops-main-prod.yaml --ref main
gh workflow run build-publish-tag-prod.yaml --ref v1.2.3
```

The selected ref must contain the workflow. Scheduled and `workflow_run`
workflows must exist on the default branch to receive their automatic events.

The SharePoint workflow has no manual dispatch trigger. Retry an
existing failed run through **Re-run failed jobs** in Actions. SharePoint retries
reuse the original PROD run and attempt without rebuilding or publishing images.
Reports must still exist; expired or deleted artifacts cannot be recovered by
rerunning the uploader. Uploading the same release tag overwrites its ZIP.

## Required configuration

Configure GitHub variables for the workflows that use them:

| Variables                                                | Usage                                                                                   |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `AZURE_TENANT_ID`                                        | Azure and SharePoint application tenant.                                                |
| `NONPROD_ACR_DOMAIN`, `NONPROD_AZURE_SUBSCRIPTION_ID`    | Nonprod image publication; the subscription is also used for nonprod GitOps deployment. |
| `PROD_ACR_DOMAIN`, `PROD_AZURE_SUBSCRIPTION_ID`          | PROD image publication; the subscription is also used for production GitOps deployment. |
| `NONPROD_AKS_CLUSTER_NAME`, `NONPROD_AKS_RESOURCE_GROUP` | Main-branch dev/int1 deployment restarts and nonprod GitOps deployment.                 |
| `PROD_AKS_CLUSTER_NAME`, `PROD_AKS_RESOURCE_GROUP`       | Production GitOps deployment target.                                                    |
| `PROD_SHAREPOINT_TEST_REPORT_UPLOAD_SITE_URL`            | SharePoint site URL, not a library view or Graph endpoint.                              |
| `PROD_SHAREPOINT_TEST_REPORT_UPLOAD_FOLDER`              | Decoded folder path, such as `Shared Documents/CDCP/Test Results`; use literal spaces.  |

GitHub secrets provide Vault access: `NONPROD_VAULT_URL`,
`NONPROD_VAULT_APPROLE_ROLE_ID`, `NONPROD_VAULT_APPROLE_SECRET_ID`, and the
corresponding `PROD_VAULT_*` secrets. AppRoles must read the relevant Azure,
Aqua, Cosign, and SharePoint secrets in their selected Vault instance.

SharePoint credentials reside at
`canada-dental-care-plan/data/shared/cicd/sharepoint`: `SHAREPOINT_CLIENT_ID`,
`SHAREPOINT_CLIENT_CERT_PFX` (base64-encoded PFX), and
`SHAREPOINT_CLIENT_CERT_PFX_PASSWORD`. The application needs a valid certificate
and SharePoint application write access to the destination; Graph permissions
alone may not suffice. Never put credential values in Git or logs.

## Reports and runners

Test and scan artifacts have seven-day retention. PR and nonprod workflows
upload separate Vitest coverage and Playwright artifacts; nightly runs upload
Playwright reports. PROD uploads `test-reports-<run-id>-<run-attempt>`, containing
coverage, Playwright HTML reports, and test results for the SharePoint uploader.

Validation uses GitHub-hosted runners. Nonprod publishing
and GitOps deployment use
`arc-runners-dshp-dev`; production GitOps, PROD publishing, and SharePoint use
`arc-runners-dshp-prod`. Self-hosted runners need the tools and network access
used by their jobs.

Self-hosted runners must be version `2.327.1` or newer for the Node.js 24
runtime used by Vault v4 and the Trivy setup and cache actions.
The shared [aqua-scan action](../actions/aqua-scan/action.yaml) installs Trivy
with setup-trivy into `runner.temp` and runs the CLI directly. Set the Trivy
version on the setup-trivy step. Scan reports are written under
`runner.temp/scan-reports` instead of the workspace. The action scans once to
JSON, then converts that report to HTML (`trivy-report-<prefix>-<run-id>-<run-attempt>` artifact),
Markdown via [trivy-markdown.tpl](../actions/aqua-scan/trivy-markdown.tpl) for
an expandable `GITHUB_STEP_SUMMARY` section with per-target severity totals and
tables of packages, vulnerabilities, versions, and titles. Summaries over 256 KiB
are omitted in favor of the HTML report artifact. The action also generates
SARIF for code scanning when `upload-sarif` is `'true'` (default);
`trivy convert` reads only Trivy JSON, not SARIF. Jobs that upload SARIF need
`security-events: write`. Aqua scannercli writes its HTML and JSON reports to
the same directory, uploads the HTML report as
`aqua-scannercli-report-<prefix>-<run-id>-<run-attempt>`, and summarizes
vulnerability counts and findings from the JSON report in `GITHUB_STEP_SUMMARY`.
The report filenames use the same suffix; local runs fall back to `local-1`
when both run values are unavailable. The Trivy scan uses `--ignore-unfixed`,
so code scanning alerts and Trivy reports list only vulnerabilities with an
available fix; the Aqua scannercli report still covers unfixed findings.

To test the Markdown template with the pinned Trivy CLI without scanning an
image, add `trivy` to `PATH` or set `TRIVY_BIN` to the executable, then run
`pnpm test --project root .github/actions/aqua-scan/trivy-summary.test.ts`.
The template tests are skipped if Trivy is unavailable; the other summary
tests do not require it.

GitOps deployment requires Azure CLI, kubectl, kubelogin,
Vault and Azure connectivity, and network access to the target AKS API. The
service principal must be authorized to obtain cluster credentials and apply
resources in `canada-dental-care-plan`.

The SharePoint upload uses `@pnp/cli-microsoft365` version `11.11.0`, pinned in
the root pnpm catalog and lockfile. Node.js 26 runs
[upload-prod-test-results-sharepoint.ts](../scripts/upload-prod-test-results-sharepoint.ts)
with native type stripping. Its `download` mode streams the exact source run
attempt's artifact to `<release-tag>.zip`. Its `upload` mode invokes the workspace
CLI through `pnpm exec`, authenticates with the decoded Vault PFX certificate,
and overwrites the destination file. Only the upload step receives credentials.
The root TypeScript configuration explicitly includes workflow scripts and
GitHub Actions tests so `pnpm run typecheck` validates them.
The runner needs npm registry access for dependency installation, plus GitHub,
Vault, Microsoft Entra, and SharePoint connectivity. Docker is not required.

Each upload creates a private authentication directory. CLI subprocesses use it
for `HOME`, `XDG_CONFIG_HOME`, and temporary storage, isolating connection files,
token caches, CLI configuration, and the CLI's temporary cache. The pnpm launcher
keeps its original `HOME` so toolchain resolution does not change. The script
disables CLI telemetry before login, suppresses child output, logs out, and
removes authentication state in `finally`. Logout or cleanup failures fail the
step without replacing an earlier upload error. The workflow invokes the
script's `cleanup` mode with `always()` when temporary directories were
published, including after cancellation. Cleanup attempts both directories and
rejects paths outside the workflow's temporary directory prefixes.
Forced runner termination can prevent cleanup. The success summary appears
only after upload and cleanup succeed.
Private authentication storage does not provide the removed container's
read-only filesystem or capability isolation. The CLI runs directly on the
trusted production runner.

Every workflow gates execution through `check-repository` to skip repositories
marked as forks. This is an operational safeguard, not a security boundary;
fork PRs running in the parent repository are not blocked by this check.

Aqua scannercli is blocking: non-zero scanner exit codes (including policy
failures) fail the scan step and stop image publication and signing.

## Shared actions

### Dependency updates with Renovate

The [self-hosted Renovate CronJob](../../gitops/nonprod/overlays/shared/renovate/README.md)
uses GitHub App credentials from Vault and
[repository policy](../renovate.json) for dependency update PRs.
The hosted Renovate workflow has been removed. Follow the CronJob runbook for
deployment, validation, activation, and pausing.
Dependabot version-update configuration has been removed in favor of Renovate.
Existing Dependabot PRs are not automatically closed by this removal.
Dependabot security-update PRs and GitHub alerts remain independently enabled
until Renovate security-fix readiness is verified. Routine Renovate writes are
controlled by the CronJob's suspension and dry-run settings.

#### Scope and update policy

The configuration extends `config:best-practices`,
`customManagers:githubActionsVersions`, `:semanticCommits`, and `:automergeAll`.
The best-practices baseline includes
`config:recommended`, the Dependency Dashboard, curated grouping, replacement
rules and workarounds, changelog helpers, Docker digest and action-SHA pinning,
configuration-migration PRs, development-dependency pinning, abandonment checks,
npm release-age protection, and weekly lockfile maintenance. The custom-manager
preset adds annotated workflow-version updates.

`:semanticCommits` explicitly enables Conventional Commit formatting for
Renovate PR titles and commits instead of depending on history detection.
The inherited prefix rules select `fix` for recognized production dependency
types and `chore` for other updates; catalog entries retain their catalog types.
The final squash message still depends on GitHub's repository settings and
maintainer edits.

##### Formatting before dependency commits

Renovate runs `pnpm format:write` once per update
branch through `postUpgradeTasks`, after dependency/lockfile updates and before
creating its commit. The root script uses Oxfmt's nested configuration and
ignore-file discovery. It formats the whole repository, so the dependency
commit may include unrelated formatting corrections. The formatter ignores
the generated pnpm lockfile.

The mounted Renovate config reads the root minimum Node.js version and exact pnpm
version from the default branch; Renovate's `postUpgradeTasks.installTools` provisions
those tools using Containerbase. Before formatting, it
installs all workspace packages and the root with
`pnpm install --recursive --include-workspace-root --frozen-lockfile --ignore-scripts` so the
workspace-pinned Oxfmt and its configuration imports are available. The first
formatting task in a run may therefore require dependency downloads; this
installation does not enable lifecycle scripts.

The frontend's nested Oxfmt config loads Tailwind CSS and its plugins from frontend
dependencies. A root-only install is insufficient; do not replace the recursive
install with `pnpm install --workspace-root`. Oxfmt can emit plugin-resolution
warnings without a failing exit code, so check dry-run logs for those warnings too.

The CronJob allows only the exact `pnpm install --recursive --include-workspace-root --frozen-lockfile --ignore-scripts`
and `pnpm format:write` commands through `RENOVATE_ALLOWED_COMMANDS`; arbitrary
post-upgrade commands and shell execution are not enabled. These commands run
the repository's root format script and formatter configuration, so protect
those files like workflow code.
Provisioning, installation, or formatting failures become Renovate artifact
errors and require maintainer attention. Verify the task in a full dry run
before activating write runs; existing formatting CI remains the final check.

An npm-manager-only package rule adds application-style exact-version pinning,
including shared pnpm catalog entries. Renovate proposes removing version ranges
and subsequently updating exact catalog versions alongside the lockfile, rather
than updating only in-range lockfile resolutions. Engines and peer dependency
declarations retain `rangeStrategy: auto`. A shared catalog entry still has a
catalog dependency type, so a peer consumer does not automatically exempt that
entry from pinning. The configuration does not use
`:pinAllExceptPeerDependencies` because it would also pin Terraform runtime and
provider constraints. Terraform and
other managers retain their inherited range strategies. This rule does not bypass
the production exclusion or private-registry rules.

File discovery uses Renovate's default enabled managers and file patterns, except
that `gitops/prod/**` is ignored entirely and Kubernetes deployment YAML discovery
is explicitly limited to `gitops/nonprod/**`. Other new supported dependency files
can be discovered without updating this configuration.

- npm dependencies in the root/frontend pnpm workspace, including the centralized
  catalog and root lockfile.
- Images in Dockerfiles, including the lowercase `frontend/dockerfile`, and
  supported Docker Compose files, including `frontend/compose.otel-local.yaml`.
  Docker updates follow the enabled managers' default behavior; major updates
  are not excluded.
- Terraform declarations and associated lockfiles under `infrastructure/`;
  Terragrunt files are also eligible under default manager discovery.
- External GitHub Actions in workflow files and nested composite action metadata.
  Keep full commit-SHA pins with release-version comments. Action major updates
  remain eligible. Supported runner and language-runtime inputs follow the
  GitHub Actions manager's default behavior.
- The pinned Renovate runtime itself, discovered as the CronJob's
  `ghcr.io/renovatebot/renovate` image tag and digest.
  Runtime upgrades are limited to the weekly Monday 00:00-03:59 UTC window.
  `updateNotScheduled: false` also prevents refreshing existing runtime PRs outside
  that window, avoiding frequent version churn. This restriction applies only to
  the runtime dependency, not the CronJob cadence.
  Kubernetes and Kustomize can discover nonprod GitOps images;
  production remains excluded.

Production promotion is a separate human-controlled PR after validation in
nonprod. All `gitops/**` updates have a permanent `automerge: false` override and
no inherited cross-file grouping, independently of the global automerge policy.
A nonprod GitOps PR still triggers deployment when manually merged;
review its rendered overlays first. Dependency updates outside GitOps retain
their inherited grouping and automerge policy.

Trivy setup updates use a narrowly scoped datasource override:
`aquasecurity/setup-trivy` is looked up through public Git tags instead of
App-authenticated GitHub GraphQL. Aqua's organization IP allowlist rejects the
runner's authenticated API requests even though the public Git repository is
accessible. The override retains the original action name, release-version
comment, and full commit-SHA pin; annotated tags resolve to their underlying
commit rather than the tag-object SHA. It does not add a PAT or broaden App
permissions. Because Renovate's `git-tags` datasource provides no publication
timestamps, this action is exempt from the three-day release-age check.
Renovate also extracts the setup-trivy `version` input as the
`aquasecurity/trivy` GitHub release, which hits the same allowlist. A matching
override looks up that Trivy CLI version through public Git tags and is likewise
exempt from the release-age check. All other dependencies retain their existing
age policies. Verify the first
workflow run after this change has no Trivy lookup warning; changelog API calls
may still be restricted even when tag and digest updates succeed.

All Docker images under the private nonprod registry
`dtsrhpdevscedacr.azurecr.io/**` are explicitly disabled before update lookup.
Application builds and reviewed environment promotion own those tags; Renovate
does not need ACR credentials to inspect or update them. Images from other
registries remain eligible under the existing policies.

Ordinary updates have a three-day minimum release age. Release timestamps are
required by default, so updates without timestamps can remain blocked. Digest
updates to `gcr.io/distroless/nodejs26-debian13` are the explicit exception: GCR does not
provide release timestamps through Renovate's Docker datasource, so those
updates use `timestamp-optional` and are eligible on each scheduled run.
Their release age cannot be enforced. Other registries without
timestamps need maintainer review rather than a global bypass. This is not an
exact equivalent of Dependabot's cooldown.

The frontend runtime uses
`gcr.io/distroless/nodejs26-debian13@sha256:...`, so its full image name
matches the Distroless rule. Renovate can refresh the pinned digest;
Node.js 26 and Debian 13 are encoded in the image name, not its tag.
This rule does not automatically migrate to a different Node.js major or Debian
release. The Dockerfile's non-root user and OpenTelemetry startup imports remain
unchanged.

Update PRs receive the `renovate` label; security-fix PRs additionally receive
`security`. Create these repository labels before activation.
For npm datasources, `security:minimumReleaseAgeNpm` uses strict internal-check
filtering to exclude releases that have not satisfied the three-day age check
from update selection. It also documents exceptions for update types where
Renovate cannot enforce release age, including lockfile maintenance, replacements,
pinning, bumps, lockfile updates, and rollbacks. These exceptions do not disable
pnpm's independent safeguards. The global three-day delay remains in effect
for other ecosystems.
The configuration enables automerge for Renovate update PRs, including major
upgrades, security fixes, and lockfile maintenance, using PR-based squash merging.
GitOps updates and infrastructure lockfile maintenance are excluded from automerge.
The temporary one-PR
rollout limits have been removed; the pinned Renovate runtime's defaults allow
10 concurrent normal update PRs and two new normal update PRs per hour.
Security-fix PRs have independent limits and can bypass the normal PR budget.
Weekly lockfile maintenance uses the preset's default
Monday 00:00-03:59 UTC window. The CronJob runs every 15 minutes in UTC,
including this window. A manual Job can process urgent updates while respecting
the configured update policy.
pnpm still enforces its release-age and trust policies during lockfile refreshes.

Weekly maintenance uses separate branches and PRs:

- `renovate/npm-lock-file-maintenance` refreshes application lockfiles and retains
  the normal PR-based squash automerge policy, subject to required checks and reviews.
- `renovate/terraform-lock-file-maintenance` refreshes infrastructure provider
  lockfiles, including those used by Terragrunt, and always requires manual merging.

Both retain the inherited Monday window. Infrastructure maintenance has
`automerge: false` independently of GitOps rules and is not grouped into the
application maintenance branch. Refreshing a Terraform lockfile can upgrade
providers within declared ranges; frontend CI does not validate those changes.
Review provider release notes and run the appropriate infrastructure validation
and an authorized nonprod plan before merging. Do not apply infrastructure merely
to validate the PR. After this configuration reaches `main`, rerun Renovate to
replace an existing mixed maintenance PR with the separate proposals.

Renovate creates the Dependency Dashboard on the first write run. It lists
pending updates and repository problems. Dry runs do not create it.

The `:automergeAll` preset enables global automerge. The default
`automergeType: "pr"` and explicit `automergeStrategy: "squash"` apply to
Renovate update PRs.
The default `platformAutomerge: true` lets GitHub
wait for all applicable merge requirements rather than waiting for another
Renovate run. It does not grant the App permission to bypass those requirements.
With the current `main` rules, required `build-frontend` and `test-frontend`
checks, an authorized approval satisfying code-owner review, resolved review
threads, and signed-commit requirements still apply. A failed check or missing
approval leaves the PR unmerged; a new push dismisses stale approvals.
Do not grant the App blanket ruleset bypass to remove the approval step.
There is no weekly Distroless restriction. Confirm the first eligible PR actually
queues GitHub squash auto-merge after activation.

npm and other supported dependencies inherit `group:monorepos` and
`group:recommended` through the best-practices baseline for Renovate-maintained
monorepo and related-package grouping. Examples include React Router, Tailwind CSS,
Vitest, Playwright, and Testing Library. The preset generally matches upstream
source URLs, with package-name matchers for some groups; matching source metadata
must be available for source-based rules. Preset group names are used.

There are no custom grouping rules. OpenTelemetry core and contrib follow their
separate inherited monorepo groups. React runtime and corresponding type packages
are grouped together by the inherited `group:reactMonorepo` and `group:react`
presets.

Packages not matched by a preset receive individual updates.
Scope membership alone no longer groups packages such as `@fortawesome/*` or
`@vitejs/*`; their resolved metadata and the curated preset determine membership.
The shared catalog remains centralized, with no duplicate package inventory.
The monorepo preset groups digest, patch, minor, and major updates; other inherited
rules use their own matching criteria.
Renovate's default `separateMajorMinor: true` keeps major updates separate from
minor/patch updates, but multiple packages' major updates can be grouped.
There is no Docker-major exclusion; Docker majors remain eligible, subject to
the Distroless schedule/age exception and other inherited rules. Grouping only
applies where an inherited preset matches.

#### GitHub App and credentials

Use the organization-owned **STN-DTS Renovate** App. Disable webhooks and user
authorization; restrict installation to the STN-DTS account and select only
approved repositories, initially `canadian-dental-care-plan`.

Following [Renovate's App guidance](https://docs.renovatebot.com/modules/platform/github/#running-as-a-github-app),
grant repository Administration read, Metadata read, Dependabot alerts read,
Checks read/write, Commit statuses read/write, Contents read/write, Issues
read/write, Pull requests read/write, and Workflows read/write. Grant organization
Members read. Merge-queue permission is not needed for this setup. Do not grant
branch-protection bypass.

The [CronJob runbook](../../gitops/nonprod/overlays/shared/renovate/README.md)
documents the Vault properties and mounted credentials. Each run requests a
CDCP-scoped installation token. App-created PRs can trigger normal CI.
Package installation scripts are disabled; API-based App commits are enabled.

Anyone able to extract the private key can mint tokens for other installations.
Use separate Apps when stronger credential isolation is required.
For key rotation, update the key in Vault, wait for External Secrets synchronization,
verify a new Job authenticates, then revoke the previous key.
Never put keys or installation tokens in Git or logs.

#### Validation and cutover

Follow the CronJob runbook for full dry runs and controlled write validation.
Set `LOG_LEVEL=debug` for detailed troubleshooting; logging defaults to `info`.
Verify catalog extraction, lockfile generation, formatting, alert access, and
App-authored PR checks rather than relying on Job success alone.

Keep Dependabot security updates, Dependency graph, and Dependabot alerts enabled
until Renovate security-fix readiness is independently verified. Do not bulk-close
security PRs. These repository security settings are independent of the removed
version-update configuration.

The CronJob polls every 15 minutes, every day, in UTC; no webhook receiver is
required. `rebaseWhen: "auto"` and `updateNotScheduled: true` retain their defaults.
Branch updates rerun relevant PR checks and can dismiss stale approvals.
GitHub platform auto-merge can complete an approved, passing PR between runs.

#### Security fixes and recovery

Renovate reads GitHub's Dependabot alerts; it does not replace the alert scanner.
Security-fix PRs are ungrouped, eligible for squash auto-merge after required
checks and approvals, and use the lowest fixed version.
The configuration enables alerts and relies on Renovate's built-in security
defaults for immediate PR creation, no grouping, and no release-age gate; global
automerge follows the global PR-based squash policy. Processing still happens only
when the CronJob runs; create a manual write Job for urgent fixes once
Renovate is enabled.

pnpm's independent release-age, trust, build, and override policies remain in
force. A young security fix may fail lockfile generation even when Renovate
considers it eligible. Inspect artifact errors and the Dependency Dashboard;
review a package-and-version-specific `minimumReleaseAgeExclude` exception when
necessary. Do not weaken the global pnpm policy or automatically bypass it.
Some transitive fixes or ecosystems may not be supported; unresolved alerts and
artifact failures require maintainer review.

If authentication, security-fix processing, or CI triggering fails after cutover,
suspend the CronJob and wait for active Jobs to finish before deploying a fix.
If returning to Dependabot version updates, restore its configuration from Git
history through a reviewed change. Keep GitHub alerts enabled throughout recovery.

### Shared action responsibilities

| Action                                                              | Responsibility                                                                        |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| [azure-acr-login](../actions/azure-acr-login/action.yaml)           | Authenticate with Vault-managed credentials; callers clean up credential directories. |
| [generate-build-vars](../actions/generate-build-vars/action.yaml)   | Generate versions, revisions, timestamps, and RC labels.                              |
| [aqua-scan](../actions/aqua-scan/action.yaml)                       | Run Trivy/Aqua scans and publish reports.                                             |
| [push-container-image](../actions/push-container-image/action.yaml) | Push tags and return the primary immutable image digest.                              |
| [sign-container-image](../actions/sign-container-image/README.md)   | Sign and verify image digests with environment-specific public keys.                  |
