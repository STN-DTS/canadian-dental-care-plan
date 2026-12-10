# Canadian Dental Care Plan GitOps manifests

This directory contains the Kustomize manifests for the Canadian Dental Care Plan
Kubernetes clusters. Nonproduction and production use separate manifest trees.

All resources use the `canada-dental-care-plan` namespace. Nonproduction overlays
add an environment suffix, such as `-dev`. Production resource names have no suffix.

## Repository structure

```text
gitops/
├── nonprod/                # Nonproduction manifests
│   ├── base/               # Shared nonproduction components
│   └── overlays/           # Nonproduction environments
└── prod/                   # Independent production manifests
  ├── kustomization.yaml
  ├── deployments.yaml    # Production workloads
  ├── services.yaml
  ├── stateful-sets.yaml
  ├── pvcs.yaml
  ├── service-accounts.yaml
  ├── roles.yaml
  ├── role-bindings.yaml
  ├── hpas.yaml
  ├── external-secrets.yaml
  ├── ingresses.yaml
  └── configs/            # Production-only generator inputs
```

See the [nonproduction guide](nonprod/README.md) or the
[production guide](prod/README.md) for environment-specific instructions.
The old `gitops/base/` and `gitops/overlays/` directories no longer exist.
The [migration plan](../.github/plans/gitops-nonprod-prod-split.md) describes the split.

## Environment features

| Environment                                     | Tier | Frontend | Redis          | OAuth Proxy | Fluentd Logging | HPA (Auto-scaling) | Error Pages (404) | Maintenance Page | Reloader | Squid Proxy |
| ----------------------------------------------- | ---- | -------- | -------------- | ----------- | --------------- | ------------------ | ----------------- | ---------------- | -------- | ----------- |
| [Dev](nonprod/overlays/dev/README.md)           | np   | ✅       | Sentinel (3)   | ✅          | ❌              | ❌                 | ❌                | ❌               | ❌       | ❌          |
| [Int1](nonprod/overlays/int1/README.md)         | np   | ✅       | Standalone (1) | ✅          | ❌              | ❌                 | ❌                | ❌               | ❌       | ❌          |
| [Int2](nonprod/overlays/int2/README.md)         | np   | ✅       | Standalone (1) | ✅          | ❌              | ❌                 | ❌                | ❌               | ❌       | ❌          |
| [iSAMS](nonprod/overlays/isams/README.md)       | np   | ✅       | Standalone (1) | ✅          | ❌              | ❌                 | ❌                | ❌               | ❌       | ❌          |
| [Otto](nonprod/overlays/otto/README.md)         | np   | ✅       | Standalone (1) | ❌          | ❌              | ❌                 | ❌                | ❌               | ❌       | ❌          |
| [Perf](nonprod/overlays/perf/README.md)         | np   | ✅       | Sentinel (3)   | ✅          | ✅              | ✅                 | ❌                | ❌               | ❌       | ❌          |
| [Prod](prod/README.md)                          | prod | ✅       | Sentinel (3)   | ✅          | ✅              | ✅                 | ✅                | ✅               | ✅       | ❌          |
| [Shared](nonprod/overlays/shared/README.md)     | np   | ❌       | ❌             | ❌          | ❌              | ❌                 | ❌                | ✅               | ✅       | ✅          |
| [Staging](nonprod/overlays/staging/README.md)   | np   | ✅       | Sentinel (3)   | ✅          | ✅              | ✅                 | ✅                | ❌               | ❌       | ❌          |
| [Training](nonprod/overlays/training/README.md) | np   | ✅       | ❌             | ❌          | ❌              | ❌                 | ❌                | ❌               | ❌       | ❌          |
| [UAT1](nonprod/overlays/uat1/README.md)         | np   | ✅       | Standalone (1) | ✅          | ❌              | ❌                 | ❌                | ✅               | ❌       | ❌          |
| [UAT2](nonprod/overlays/uat2/README.md)         | np   | ✅       | Standalone (1) | ✅          | ❌              | ❌                 | ❌                | ✅               | ❌       | ❌          |

> **np** = nonprod

## Configuration

The shared nonproduction overlay includes a
[self-hosted Renovate CronJob](nonprod/overlays/shared/renovate/README.md)
for dependency maintenance. Scheduled write runs are enabled every 15 minutes.
It is not deployed to production.

`ExternalSecret` resources fetch application secrets from HashiCorp Vault through
`vault-backend` every hour. External Secrets Operator creates the Kubernetes Secrets.
Nonproduction name-reference configuration adds the environment suffix to Secret
references. Production uses unsuffixed names.

Workloads with `secret.reloader.stakater.com/auto: 'true'` restart when their
referenced Secrets change.

Document-upload OAuth uses the same Entra issuer in every environment. Select
the frontend `ExternalSecret` credentials for the Interop environment and
stream used by the document-upload endpoint, including any endpoint override.
Stream 1 credentials are mapped for int1 (int), staging and uat1 (uat), perf
(prf), and production (prd). Dev and training use the mock provider.

Int2, uat2, and otto use UAT streams 3, 2, and 4 respectively; matching OAuth
credentials have not been configured. The default provider also requires an
EWDU encapsulation password at startup, even when document upload is disabled;
only uat1 currently maps one. Before rollout, configure the missing credentials
and confirm that `vault-backend` can read the referenced Vault paths.

Nonproduction overlays compose shared optional sidecars such as `oauth-proxy`
via Kustomize Components (`nonprod/base/oauth-proxy/`) and use strategic merge
patches in `patches/` for Fluentd sidecars and overlay-specific image or
resource overrides. Base components define ConfigMap generators; overlays
override frontend values via `behavior: merge`, while `oauth-proxy` overlays
layer an `oauth-proxy` ConfigMap after `oauth-proxy-base` via `envFrom`.
Production defines workloads and ConfigMap generators directly in `prod/`.

Frontend pods with an `oauth-proxy` sidecar use the pod-template annotation
`container.inject.dynatrace.com/oauth-proxy: 'false'` to exclude that container
from Dynatrace injection. Other containers remain eligible for injection. The
template change rolls affected frontend pods after deployment; verify the proxy
exclusion and frontend instrumentation in the cluster.

Where deployed, the OAuth proxy uses the digest-pinned v7.15.6 image. This
upgrade changes CSRF cookie expiration validation and tightens skip-auth
matching for ambiguous paths. Verify sign-in and health-probe bypass after
deployment.

Nonproduction uses `dtsrhpdevscedacr.azurecr.io`. Production uses
`dtsrhpprodscedspokeacr.azurecr.io` with pinned image versions.

Production does not consume Kustomize inputs from `nonprod/`.
Do not synchronize nonproduction manifests into production.

## Requirements

### Shared API caches

Shared API caches automatically reuse the application Redis singleton; no
separate cache backend switch or hardcoded cache prefix is needed. The prefix
derives from `OTEL_SERVICE_NAME`, `OTEL_ENVIRONMENT` and the image's `BUILD_VERSION`.
Replicas share these values, while different environments and image versions
have separate namespaces. Do not use a per-pod instance ID. All frontend pods
in that deployment use the existing Redis primary/Sentinel configuration for
BentoCache L2 and Pub/Sub invalidation of their separate memory L1 caches.
Redis credentials must permit the existing cache commands and `PUBLISH`,
`SUBSCRIBE`, and `UNSUBSCRIBE`. Health checks remain process-local. Training,
which has no Redis workload, inherits memory-only API caches.

Application cache keys are separate from session keys. Cached eligibility
responses contain personal data and use the same protected Redis infrastructure;
their keys are hashed, TTLs are bounded, and request-dependent keys and payloads
are not logged.
Do not reuse the same deployment identity across unrelated applications sharing
Redis. Image versions isolate cache schemas during rolling upgrades; old entries
expire by TTL.

Use these versions to match PR validation:

| Tool                                               | Version |
| -------------------------------------------------- | ------- |
| [Kubectl](https://kubernetes.io/docs/tasks/tools/) | 1.37.1  |
| Embedded [Kustomize](https://kustomize.io/)        | 5.8.1   |

The PR validation job installs this renderer and verifies its published checksum.

Install the [validation dependencies](../.github/scripts/gitops/requirements.txt),
then run the tests from the repository root:

```shell
python3 -m unittest discover -s .github/scripts/gitops/tests -v
```

The isolation guard rejects remote inputs, paths outside the permitted tree,
and missing inputs. It also rejects unsupported Kustomize fields, including
plugin generators, plugin transformers, and Helm inputs.

## Usage

### Preview rendered manifests

Run these commands from the repository root:

```shell
kubectl kustomize gitops/nonprod/overlays/{target-environment}
kubectl kustomize gitops/prod
```

Replace `{target-environment}` with an overlay directory name, such as `int1`.
Rendering checks local inputs. It does not verify cluster access or deployment.

### Apply manifests to a cluster

The [GitOps operator (nonprod) workflow](../.github/workflows/gitops-main-nonprod.yaml)
deploys nonproduction changes from `main`. Pushes select overlays based on the
changed files. Manual and reusable runs deploy shared resources and all discovered
nonproduction environments. They share one AKS cluster and namespace.
The workflow does not deploy `prod/` and rejects refs other than `main`.

The workflow replaces the paused TeamCity **Synchronize all environments** job.
TeamCity already uses `gitops/nonprod/overlays/`, so this handoff does not change
the manifest paths. Merging the workflow starts a full nonproduction deployment.
Before merging, check the runner's tools, target cluster, and deployment permissions.
Confirm that no TeamCity build is running. Keep TeamCity paused to avoid competing
deployments.

From the repository root, request a full nonprod deployment with:

```shell
gh workflow run gitops-main-nonprod.yaml --ref main
```

See the [workflow documentation](../.github/workflows/README.md#nonprod-gitops-deployment)
for selection rules, credentials, and runner requirements. CI does not generate
application-secret files.
Verify the first live GitHub deployment after the handoff.
To roll back, follow the [rollback instructions](nonprod/README.md#workflow-rollback)
and merge a revert into `main`.
