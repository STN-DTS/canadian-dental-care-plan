# Nonproduction GitOps

This tree contains the manifests for dev, int1, int2, isams, otto, perf, shared,
staging, training, uat1, and uat2. Production does not use these bases
or overlays. Do not synchronize changes into production.

From the repository root, render an environment with
`kubectl kustomize gitops/nonprod/overlays/{environment}`.

The frontend base defines the shared `audit-logs` volume and mounts it at
`/app/logs`. UAT1, perf, dev, and int1 inherit this mount. Perf runs the same
frontend image as UAT1 so its Fluentd sidecar verifies archive delivery from
`/app/logs` before production promotion. Dev and int1 also inherit
the `:latest` image. Older version-pinned frontend overlays replace the base
mount with `/home/node/logs`.

The old `gitops/base/` and `gitops/overlays/` directories no longer exist.
TeamCity already uses `gitops/nonprod/overlays/{environment}`, so the move
to GitHub deployment does not change the manifest paths.

## Shared OAuth proxy component

Nonproduction overlays that gate external access behind Azure AD (`dev`, `int1`,
`int2`, `isams`, `perf`, `staging`, `uat1`, and `uat2`) include the Kustomize
Component `base/oauth-proxy/`. It patches the `frontend` Deployment (adding the
`oauth-proxy` sidecar container and Dynatrace exclusion annotation) and Service
(exposing `application` on port `80` and `oauth-proxy` on port `81`), and
generates the `oauth-proxy-base` ConfigMap with shared `OAUTH2_PROXY_*` defaults
(including skipping auth for `GET /api/livez` and `GET /api/readyz`).

Each consuming overlay keeps only its environment-specific overrides (such as
`OAUTH2_PROXY_COOKIE_DOMAINS`, plus `OAUTH2_PROXY_SKIP_AUTH_ROUTES` for
`GET /.well-known/jwks.json` and `POST /auth/backchannel-logout` in `isams`) in
`configs/oauth-proxy/config.conf`, which Kubernetes loads after
`oauth-proxy-base` via `envFrom` so overlay values take precedence. `otto`,
`training`, and `shared` do not include this component.

## Fluentd archiver rollouts

Perf and staging use the single-instance `base/fluentd-archiver` Deployment.
Its `audit-logs` PVC uses `ReadWriteOnce`, which allows read-write mounts from
one node. The Deployment uses `Recreate` so the old pod stops before Kubernetes
creates its replacement. A rolling update can stall when the replacement lands
on another node and cannot attach the disk while the old pod still holds it.

Archiving pauses while the replacement starts and the disk reattaches.
The strategy preserves the PVC and its access mode. It does not provide high
availability or guarantee lossless forwarding. After an approved rollout, verify
frontend Fluentd buffering and eventual archive delivery across the pause.

`base/fluentd-archiver/configs/fluentd.conf` writes daily UTC archives to
`/logs/audit-YYYY-MM-DD.log.gz` using `compress gzip` with `append true` and a
file-backed buffer at `/logs/buffer` (`flush_mode interval`, `flush_interval 5m`,
`flush_at_shutdown true`, `chunk_limit_size 16m`, `total_limit_size 64m` for the
`256Mi` nonproduction PVC). Appended files are RFC 1952 multi-member gzip
streams; read them with tools that support concatenated members (`gzip -dc`,
`gunzip`, `zcat`, `zgrep`).

Production uses separate manifests under `gitops/prod/` with larger buffer caps
for its `32Gi` PVC.

## Redis topologies (Standalone vs Sentinel HA)

Nonproduction overlays choose between two explicit Redis 8.12 bases under
`gitops/nonprod/base/`:

| Topology                 | Base                    | Redis pods                 | Sentinel containers | Quorum | Frontend config                                                     | Behavior on restart or pod failure                                             |
| ------------------------ | ----------------------- | -------------------------- | ------------------- | ------ | ------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Single-Node (Standalone) | `base/redis-standalone` | 1                          | 0 (disabled)        | N/A    | `REDIS_STANDALONE_HOST`, `REDIS_STANDALONE_PORT`                    | Single pod restarts in place; brief downtime while the pod recreates.          |
| Minimum HA (Sentinel)    | `base/redis-sentinel`   | 3 (1 primary + 2 replicas) | 3 (sidecars)        | 2      | `REDIS_SENTINEL_NAME`, `REDIS_SENTINEL_HOST`, `REDIS_SENTINEL_PORT` | Graceful `preStop` handover on rollouts and automatic failover for 1 pod loss. |

- **Sentinel HA overlays (`base/redis-sentinel`):** `dev`, `perf`, `staging`
- **Standalone overlays (`base/redis-standalone`):** `int1`, `int2`, `isams`, `otto`, `uat1`, `uat2`
- **No Redis:** `training` (memory-only sessions and caches)

### Why 1-replica Sentinel is not supported

Do not deploy `base/redis-sentinel` with `replicas: 1`:

- **No failover is possible.** Each pod runs `redis` and `redis-sentinel` as
  sidecars. When a single pod restarts (for example, during an image update),
  both Redis and Sentinel stop together, leaving zero replicas to promote and
  zero Sentinels answering port `26379`. Lowering quorum from `2` to `1` does
  not fix this because there is still no replica to fail over to.
- **`CKQUORUM` fails and client reconnects amplify errors.** With 1 Sentinel and
  `quorum: 2`, `SENTINEL CKQUORUM myprimary` returns
  `NOQUORUM 1 usable Sentinels. Not enough available Sentinels to reach the specified quorum for this master`.
  Normal Redis reads and writes still work (Sentinel quorum gates failover, not
  data writes, and `@redis/client` does not call `CKQUORUM`), but every single-pod
  restart produces a burst of Sentinel rediscovery errors until the pod returns.

### Sentinel HA operational notes

- **Verify quorum per Sentinel pod.** Run `SENTINEL CKQUORUM` against each pod
  directly rather than through the load-balanced `redis-<env>` Service:

  ```sh
  kubectl -n canada-dental-care-plan exec redis-dev-0 -c redis-sentinel -- \
    redis-cli -p 26379 SENTINEL CKQUORUM myprimary
  ```

  Healthy 3-pod environments report `+OK 3 usable Sentinels. Quorum and failover authorization can be reached`.

- **Sidecar fate-sharing and node spread.** Because `redis-sentinel` shares each
  pod with `redis`, losing a pod removes both a Redis member and a Sentinel vote.
  `base/redis-sentinel/stateful-sets.yaml` uses a soft hostname spread
  (`whenUnsatisfiable: ScheduleAnyway`); if 2 of 3 pods land on the same node,
  losing that node breaks quorum and majority.
- **PodDisruptionBudget scope.** `base/redis-sentinel/pdbs.yaml` sets
  `maxUnavailable: 1`, which protects voluntary node drains in 3-pod overlays
  (not node failures or StatefulSet rollouts). `base/redis-standalone` omits the
  PDB because `maxUnavailable: 1` provides no protection on a single pod.
- **Sentinel off-CPU warning threshold.** Redis 8.12 enables `off-cpu-tracking`
  by default and gates `Slow command off-CPU` and `Event loop cycle off-CPU`
  warnings on `slowlog-log-slower-than` (default `10000` µs / 10 ms). Because
  Sentinel resolves announced pod hostnames synchronously during 2-second
  `HELLO` exchanges against CoreDNS, routine lookups routinely exceed 10 ms.
  `base/redis-sentinel/configs/sentinel.conf` sets `slowlog-log-slower-than 100000`
  (100 ms) so `off-cpu-tracking` remains enabled for real stalls while avoiding
  routine DNS warning noise. The data-serving `redis` container retains the
  default 10 ms threshold.
- **Persistence (`appendonly yes` with `save ""`).** Both `base/redis-sentinel`
  (`configs/primary.conf`) and `base/redis-standalone` (`--save ''`) disable
  periodic `dump.rdb` snapshots because AOF is enabled (with Redis's default RDB
  preamble on AOF rewrites), avoiding redundant 5-minute `BGSAVE` forks, disk
  I/O, and log noise. Replica full sync still runs on demand.

### Migrating an overlay between Sentinel and Standalone

- `base/redis-standalone` runs directly as non-root (`runAsUser: 999`,
  `runAsGroup: 999`, `fsGroup: 999`) and passes Redis settings via container
  `args`, so it requires no `ConfigMap`, `init.sh`, or `start-redis.sh`
  workaround (there is no writable `/data/redis.conf` for `CONFIG REWRITE` to
  persist duplicate `loadmodule` directives into).
- `base/redis-standalone` preserves the StatefulSet's immutable identity
  (`metadata.name: redis`, selector labels, `serviceName: redis-headless`, and
  the `data` `volumeClaimTemplate`), so `kubectl apply` updates existing
  single-pod overlays in place without recreating PVCs. Any leftover
  `/data/sentinel.conf` or `/data/replica.conf` files on migrated PVCs are
  ignored by standalone Redis.
- The frontend selects Sentinel whenever `REDIS_SENTINEL_NAME` is set. When
  switching to standalone, remove `REDIS_SENTINEL_*` and set
  `REDIS_STANDALONE_HOST=redis-<env>` and `REDIS_STANDALONE_PORT=6379` in the
  same deployment.
- `kubectl apply` does not prune resources removed from an overlay. After
  migrating an overlay from Sentinel to standalone, optionally delete its
  obsolete `PodDisruptionBudget`:

  ```sh
  kubectl -n canada-dental-care-plan delete pdb redis-<env>
  ```

## Redis startup workaround

Overlays that use `base/redis-sentinel` run `configs/start-redis.sh` before the
official image entrypoint. `CONFIG REWRITE` saves the image's four bundled
`loadmodule` directives in the Redis configuration. The entrypoint adds those
modules again on restart, which causes Redis to abort. The startup script
removes the saved directives before calling the entrypoint.

The startup script preserves authentication, replication, file ownership, and
permissions. It rejects bundled module directives with custom arguments rather
than discard them. Sentinel startup, image tags, and storage remain unchanged.
`base/redis-standalone` does not need this workaround because it runs from
container `args` with no config file on `/data`. Production does not use these
bases.

Render dev without deploying it:

```sh
kubectl kustomize gitops/nonprod/overlays/dev >/dev/null
```

### Run the optional regression check

`base/redis-sentinel/tests/redis-startup.sh` reproduces the bug and checks the
workaround. The ConfigMap and StatefulSet do not reference it. You can delete
the test script without affecting deployment or Redis startup. Keep
`base/redis-sentinel/configs/start-redis.sh`, its ConfigMap entry, and its
StatefulSet command and volume mount. Those files and settings run the
workaround.

The test requires Bash and Podman. It needs no cluster credentials, Kubernetes
access, or local Redis installation. If the image is not cached, Podman needs
registry access to download it.

From the repository root, run:

```sh
bash gitops/nonprod/base/redis-sentinel/tests/redis-startup.sh
```

The test uses `redis:8.10.3-trixie` by default to reproduce the failure without the workaround.
It then runs two cycles of `CONFIG REWRITE` and restart through the startup
script. It checks data, authentication, replication settings, file ownership,
permissions, non-root Redis execution, and invalid configurations.

The container uses a read-only root filesystem, temporary data directories,
synthetic data, and a test password. It mounts only the two scripts, publishes
no ports, and has no external network access. Podman removes it when the test exits.

Success prints `PASS:` messages and exits with status `0`. The last message is:

```text
PASS: missing configuration fails explicitly.
```

The duplicate-module crash and rejected invalid configurations are expected.
A nonzero exit status means the test failed. Read the error output and Redis
log excerpt before changing the workaround.

To check another affected image, set `REDIS_TEST_IMAGE`:

```sh
REDIS_TEST_IMAGE=docker.io/library/redis:8.10.3-trixie bash gitops/nonprod/base/redis-sentinel/tests/redis-startup.sh
```

The test expects the unmodified entrypoint to reproduce the bug.
If a future image fixes it, update that expectation and confirm repeated
restarts work before removing the workaround.

### Validate after deployment

Merging a base change into `main` selects all nonproduction environments for
deployment. After deployment, check Redis pod readiness, the Redis and Sentinel
logs, and an application session round trip.

Run disruptive checks only in nonproduction during an approved test window.
Run `CONFIG REWRITE`, then restart only the Redis server container.
Do not recreate the pod. Pod recreation reruns init and does not test the same
failure path.

The local startup test does not verify Sentinel failover. See the next section
for `base/redis-sentinel` role assignment and failover checks.

## Redis role assignment on pod start

`base/redis-sentinel/configs/init.sh` runs before Redis and Sentinel in every
`base/redis-sentinel` pod start. Redis and Sentinel announce pod DNS names, such
as `redis-0.redis-headless`, instead of pod IP addresses. Saved Sentinel state
therefore still names the right pods after they are recreated with new IP
addresses. The headless service sets `publishNotReadyAddresses: true`, so these
names resolve while pods are still starting, such as when every pod restarts at
once.

Init asks peer Sentinels for the primary and its flags. All replies must agree
without `o_down` or `failover_in_progress`. A different primary must answer
`ROLE` as `master`. If discovery remains unresolved after 90 seconds, init
exits for Kubernetes to retry. Neither saved state nor pod order chooses a primary.

For a new cluster or complete outage, follow the [controlled cold-start
procedure](../prod/README.md#redis-cold-start-new-cluster-or-complete-outage-only)
in the affected overlay, using the suffixed pod name (for example,
`BOOTSTRAP_PRIMARY=redis-dev-2`). Earlier pods may start as replicas before
that primary answers `ROLE`. Never leave the setting in the base or overlay.

Init rebuilds `sentinel.conf` from the template on every start. It seeds the
monitor with the chosen primary and keeps the existing `sentinel myid`.
Without that identifier, the other Sentinels keep a stale entry for every pod
recreation. Stale entries raise the number of votes needed for a failover.
Init gives the `redis` user ownership of `/data`, the generated configs
(`sentinel.conf` with mode `0600`), and any existing persistence files
(`appendonlydir` and `*.rdb`), leaving `lost+found` untouched. Both the
`redis` and `redis-sentinel` containers set `SKIP_FIX_PERMS=1` because the
official entrypoint skips its own permission fixes when config files or
`lost+found` are present in `/data`.

Every node uses the append-only file settings from `primary.conf`, so a
replica that Sentinel promotes keeps its data across restarts. `init.sh`
derives the suffixed headless service and seed primary (`<statefulset>-0.<headless-service>`)
from the pod's StatefulSet FQDN (falling back to the template service plus the
StatefulSet suffix), so Sentinel overlays do not duplicate `replica.conf` or
`sentinel.conf`.

Init does not trace commands, so it does not print the Redis password.

## Redis primary handover on pod stop

When Kubernetes stops the primary pod in a `base/redis-sentinel` overlay, such
as during a rollout or a node drain, `base/redis-sentinel/configs/prestop-redis.sh`
hands the primary role to a replica before Redis stops. If the pod is primary
with at least one connected replica, the hook waits until the Sentinel in the
same pod lists a healthy replica, pauses writes with `CLIENT PAUSE WRITE`, and
sends `SENTINEL FAILOVER` to that Sentinel, retrying until Sentinel accepts it.
It then waits for Sentinel to report another primary. The whole hook stops after
20 seconds. Writes stay paused until Redis stops, so the former primary accepts
no write after the replica is promoted. On a replica, or a primary without
replicas, the hook exits at once.

The replica check comes first because paused writes also block the `PUBLISH`
that Sentinel sends on its link to the primary. Sentinel then stops refreshing
the primary's `INFO`, which is where it discovers replicas. Init rebuilds
`sentinel.conf` without the replica list, so for several seconds after a pod
restarts, Sentinel knows no replica and answers `NOGOODSLAVE`.

Kubernetes runs every container's preStop hook at the same time.
`base/redis-sentinel/configs/prestop-sentinel.sh` keeps the Sentinel container
running while Sentinel still reports this pod as primary and its Redis still
listens, up to 25 seconds. The Sentinel that receives `SENTINEL FAILOVER` runs
the failover, so it must outlive it. Both hooks fit within the default 30-second
termination grace period.

Without the hooks, clients wait for Sentinel to notice the stopped primary after
`down-after-milliseconds` (5 seconds) before a failover starts. In the Podman
check, the planned handover takes 2 to 3 seconds, or up to about 8 seconds right
after every pod restarted.

### Run the Sentinel rejoin check

`base/redis-sentinel/tests/redis-sentinel-rejoin.sh` starts three Redis and
Sentinel containers on an internal Podman network with fresh root-owned `/data`
volumes (including a root-owned `lost+found` directory) and synthetic data. It
verifies that Redis and Sentinel start without permission or unknown-file
warnings, that `lost+found` stays untouched, and that Sentinel persists its
`myid` to `/data/sentinel.conf`. It removes the primary, waits for Sentinel to
promote a replica, and recreates pods with new IP addresses. It checks that
recreated pods replicate from the current primary, that Sentinel reports pod DNS
names, that each Sentinel lists exactly two peers, and that every node uses the
append-only file. It then kills every pod, explicitly designates the last
primary for recovery, restarts in ordinal order and checks the last write. It runs both
preStop hooks on a replica, which must leave the primary in place, and on the
primary, which must promote a replica in under 5 seconds without losing the last
write, and the stopped primary must rejoin as a replica. Finally, it checks that
init logs omit the password. Podman removes the containers, volumes, and network
when the test exits.

From the repository root, run:

```sh
bash gitops/nonprod/base/redis-sentinel/tests/redis-discovery.sh
bash gitops/nonprod/base/redis-sentinel/tests/redis-sentinel-rejoin.sh
```

Success prints `PASS:` messages and exits with status `0` in about two minutes.
Set `REDIS_TEST_IMAGE` to test another image, or `REDIS_CONFIG_DIRECTORY` to
test another copy of `base/redis-sentinel/configs`.

### Roll out the change

A change to `init.sh` or the preStop hooks changes the Redis ConfigMap name, so
every overlay that uses this base rolls its Redis pods. With three replicas, the
rollout recreates `redis-2`, `redis-1`, then `redis-0`. Recreated pods join the
current primary. When the primary is recreated, Sentinel fails over once and the
former primary rejoins as a replica. Pods keep the preStop hooks of the spec they
were created with, so the first rollout that adds the hooks still uses the
unplanned failover; later rollouts use the planned handover. Existing replicas
switch on the append-only file and rebuild it from the primary during their
first sync.

After deployment, check in perf and staging that `SENTINEL MASTER myprimary`
reports `num-slaves` 2 and `num-other-sentinels` 2, and that
`SENTINEL GET-MASTER-ADDR-BY-NAME myprimary` returns a pod DNS name.

## Pod CPU limits

Nonproduction Deployments and StatefulSets omit `limits.cpu` while keeping
`requests.cpu`, `requests.memory`, and `limits.memory`. Linux CFS CPU quotas
can throttle short bursts (for example, Redis Sentinel or Node.js event-loop
work) even when the node has idle CPU. Retaining `requests.cpu` preserves
scheduling guarantees, Linux CPU shares under contention, and `frontend`
`HorizontalPodAutoscaler` utilization targets (which are calculated against
`requests.cpu`). Retaining `limits.memory` prevents a leaking container from
starving the node.

- `base/reloader/deployments.yaml` omits the `GOMAXPROCS` `resourceFieldRef`
  that previously referenced `limits.cpu`.
- The batch `renovate` CronJob in `overlays/shared/renovate/cronjobs.yaml`
  retains `limits.cpu: '2'` to bound multi-process batch runs on shared nodes.
- Production manifests under `gitops/prod/` are independent and updated
  separately after nonproduction verification.

## Container images

Shared Squid, maintenance-page, and 404-page images use version tags and
multi-platform digest pins. The Docker Hub tags were more than three days old
when selected. Maintenance and 404 overlay overrides use the same pins.
Squid uses Canonical's `6.6-24.04_edge` image on Ubuntu 24.04 LTS.
The upstream `_edge` tag does not guarantee a stable release.

Fluentd archivers and frontend sidecars in perf and staging use the same
`docker.io/fluentd:v1.19.3-debian-1.0` multi-platform digest pin.
The image was more than three days old when selected. Perf upgrades from 1.16.
Check log forwarding and archive writes after deployment.
Production image references remain unchanged.

Renovate proposes nonproduction image updates without automerge.
Render the affected overlays before merging. A merge to `main` triggers
deployment. Renovate excludes production. Promote tested pins through a separate
reviewed production change.

## Automated deployment

The [GitOps operator (nonprod) workflow](../../.github/workflows/gitops-main-nonprod.yaml)
deploys this tree to one nonproduction AKS cluster in the
`canada-dental-care-plan` namespace. Every run must use `main`.

The workflow replaces TeamCity's **Synchronize all environments** job, which
is paused for this handoff. Merging the workflow into `main` deploys shared
resources and all ten environments. Before merging, check the target cluster,
credentials, runner tools, and cluster access. Confirm that no TeamCity build
is running. Keep TeamCity paused. GitHub's concurrency lock does not cover
TeamCity builds.

The workflow discovers environment directories containing a Kustomization under
`gitops/nonprod/overlays`, excluding `shared`. It includes new overlays without
changes to workflow filters or apply steps. It ignores directories without a
Kustomization.

On pushes, overlay changes select the affected environments. Base changes select
all discovered environments. Changes to `shared` or its referenced bases select
shared deployment. Workflow-file changes select all overlays.

Selected overlays use one runner and Azure authentication session.
If selected, shared deployment must succeed before environment deployment starts.
Skipping unchanged shared resources does not block the selected environments.
The workflow deploys environments one at a time in alphabetical order and groups
logs by overlay. If an environment fails, deployment continues for the remaining
environments, but the job fails overall. The job has a 20-minute timeout.

Manual and reusable runs apply shared resources and all environments. From the
repository root, request a manual run with:

```shell
gh workflow run gitops-main-nonprod.yaml --ref main
```

The workflow fetches Azure deployment credentials, not application secrets.
External Secrets Operator supplies those from Vault through `vault-backend`.
The workflow does not generate application-secret files or deploy production.

See the [workflow documentation](../../.github/workflows/README.md#nonprod-gitops-deployment)
for selection rules, GitHub configuration, runner tools, and cleanup.
Live GitHub deployment remains unverified. Check the first run after merging.
Local rendering does not verify deployment access.

## Workflow rollback

Revert the affected manifest changes and merge the revert into `main`.
The resulting push deploys the selected overlays. A manual run from `main`
reapplies all overlays. The prerequisite gate rejects older branches and tags
because it accepts only `refs/heads/main`.

Reverting manifests does not delete resources that the original change created.
Review resource removals before rollback.

## Secret management

External Secrets Operator creates the frontend, OAuth proxy, and Redis Secrets
from Vault through `vault-backend`. Bases and overlays do not generate Secret
placeholders or require secret-input files. ConfigMap generators supply
application configuration.

The frontend base loads
[secret-name-references.yaml](base/frontend/secret-name-references.yaml), which
rewrites `envFrom.secretRef.name` using `ExternalSecret` names for Deployment
and StatefulSet containers, including init containers. For example, `frontend`
becomes `frontend-uat1`, matching the Secret that the operator creates.
Each `ExternalSecret` must use its own name for the target Secret.

During migration, keep live operator-managed Secrets even when their generated
placeholders disappear from rendered manifests. Do not delete or prune them.
For a new deployment, workloads must wait for the operator to create and populate
their Secrets. When rendering an overlay, check that every workload Secret
reference matches an `ExternalSecret` target.
