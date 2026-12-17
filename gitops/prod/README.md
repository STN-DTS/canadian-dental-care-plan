# Production GitOps

This is the standalone production Kustomize root. It owns the effective
production resource definitions and declarative generator inputs; it does not
import nonproduction or the legacy shared base. Render locally with
`kubectl kustomize .`.

Production resources are grouped by kind in `deployments.yaml`, `services.yaml`,
`stateful-sets.yaml`, `pdbs.yaml`, `pvcs.yaml`, `service-accounts.yaml`,
`roles.yaml`, `role-bindings.yaml`, `hpas.yaml`, and `external-secrets.yaml`.
They contain effective production defaults and logical generator references;
Kustomize updates their ConfigMap hashes when inputs change.
`ingresses.yaml` is the active routing manifest. Maintenance, apply-maintenance,
letters-maintenance, and renew-error variants remain dormant local files.
Through the approved operational workflow, comment out `./ingresses.yaml` and
uncomment exactly one alternative in this root's `kustomization.yaml`; render
and review before deploying. Restore the normal selection to roll back.
TLS secrets are provisioned out-of-band and are not managed by this root.

## Redis Sentinel configuration and startup

The production Redis `StatefulSet` runs three replicas with `redis` and
`redis-sentinel` containers backed by `2048Mi` `ReadWriteOnce` PVCs:

- `configs/redis/init.sh` discovers the active primary from running Sentinels.
  It retries for 90 seconds on silence, disagreement, incomplete replies,
  failover or an unconfirmed primary, then exits for Kubernetes to retry.
  Neither saved state nor pod order authorizes promotion. Init announces
  stable pod DNS names, preserves
  Sentinel `myid`, enables AOF on every node, and aligns `/data` permissions for
  the `redis` user without modifying `lost+found`.
- `configs/redis/primary.conf` configures AOF persistence (`appendonly yes` with
  `save ""` to disable redundant periodic `dump.rdb` snapshots) alongside
  `maxmemory 512mb` and `maxmemory-policy volatile-lru` inside a `1Gi` container
  memory limit (`512Mi` request), preserving fork copy-on-write headroom.
- `configs/redis/sentinel.conf` sets `slowlog-log-slower-than 100000` (100 ms)
  so Redis 8.12 `off-cpu-tracking` stays enabled for real stalls without
  emitting routine warnings during synchronous CoreDNS lookups on Sentinel's
  2-second `HELLO` exchanges. The data-serving `redis` container retains the
  default 10 ms threshold.
- `configs/redis/start-redis.sh` runs before the official image entrypoint to
  strip bundled module directives (`RedisSearch`, `RedisBloom`,
  `RedisTimeSeries`, `RedisJSON`) written by `CONFIG REWRITE` so restarts do not
  abort on duplicate modules.
- `configs/redis/prestop-redis.sh` and `configs/redis/prestop-sentinel.sh`
  coordinate planned primary handover during pod termination, paired with
  `publishNotReadyAddresses: true` on `redis-headless`,
  `terminationGracePeriodSeconds: 60`, hostname soft `topologySpreadConstraints`,
  and a `PodDisruptionBudget` (`maxUnavailable: 1`, `pdbs.yaml`).

From the repository root, render without deploying:

```sh
kubectl kustomize gitops/prod >/dev/null
```

Run the discovery checks and Podman tests against the production scripts:

```sh
REDIS_CONFIG_DIRECTORY="$PWD/gitops/prod/configs/redis" \
  bash gitops/nonprod/base/redis-sentinel/tests/redis-discovery.sh

podman run --rm --network none --read-only \
  --tmpfs /data:rw,mode=0777 --tmpfs /tmp:rw,mode=1777 \
  --volume "$PWD/gitops/prod/configs/redis/start-redis.sh:/etc/start-redis.sh:ro" \
  --volume "$PWD/gitops/nonprod/base/redis-sentinel/tests/redis-startup.sh:/etc/test-redis-startup.sh:ro" \
  --entrypoint bash docker.io/redis:8.12.2-trixie \
  /etc/test-redis-startup.sh --container

REDIS_TEST_IMAGE=docker.io/redis:8.12.2-trixie \
REDIS_CONFIG_DIRECTORY="$PWD/gitops/prod/configs/redis" \
  bash gitops/nonprod/base/redis-sentinel/tests/redis-sentinel-rejoin.sh
```

The tests use synthetic data and no production mounts or cluster access.

## Rollout order, verification, and recovery

### Pre-flight checks

Before applying major releases or StatefulSet/PDB changes to production:

1. Confirm prod AKS server version is `>= 1.30` (`kubectl version`) so
   `lifecycle.preStop.sleep` on the distroless frontend container is supported.
2. Confirm the production deploy SPN can manage `policy/v1`
   `PodDisruptionBudget` resources
   (`kubectl auth can-i create poddisruptionbudgets.policy -n canada-dental-care-plan`)
   and run `kubectl apply --kustomize ./gitops/prod/ --dry-run=server`.
3. Confirm `vault-backend` `SecretStore` syncs all required `ExternalSecret`
   keys (including `EWDU_ENCAPSULATION_PASSWORD` and document-upload OAuth
   credentials).
4. Before migrating legacy IP-based Sentinel pods to hostname-announcing pods,
   check `sentinel get-master-addr-by-name myprimary` and confirm `redis-0` is
   primary (fail over to `redis-0` first if not) to avoid mixed IP/DNS Sentinel
   disagreement during the first rolling upgrade.

### 3-phase maintenance rollout

1. **Phase 1 (Maintenance Mode):** Update the `maintenance` ConfigMap start/end
   literals and switch `./ingresses.yaml` to `./ingresses-maintenance.yaml` in
   `kustomization.yaml`. Deploy at the start of the maintenance window, wait for
   `kubectl rollout status deploy/maintenance -n canada-dental-care-plan`, and
   confirm public `srv024.service.canada.ca` returns HTTP `503` with the
   expected EN/FR times.
2. **Phase 2 (Release & GitOps Alignment):** Deploy workload, image, secret,
   Redis/Sentinel, and ingress updates while public traffic remains behind
   `503`. Verify:
   - `fluentd-archiver` (`strategy: Recreate`) terminates its previous pod
     before attaching the `ReadWriteOnce` archive PVC without `Multi-Attach`
     stalls.
   - `ExternalSecret` resources (`frontend`, `oauth-proxy`, `redis`) sync
     cleanly.
   - All three `redis` pods are `Ready`, `sentinel ckquorum myprimary` passes,
     and two healthy replicas replicate from the primary.
   - Frontend pods are `Ready`, audit logs written to `/app/logs` are tailed by
     the `fluentd` sidecar at `/logs` and reach the archive PVC, and internal
     sanity tests via `https://canada-dental-care-plan.prod-dp-internal.dts-stn.com`
     pass (including a full RAOIDC login → callback → protected page → logout
     round trip and a `doc-upload` test > 1 MB).
3. **Phase 3 (Go Live):** Flip `./ingresses-maintenance.yaml` back to
   `./ingresses.yaml` in `kustomization.yaml` once validation completes.
   Confirm `srv024.service.canada.ca` serves the live application and monitor
   Redis `used_memory`, `connected_clients`, `evicted_keys`, pod memory, and
   `429` rate-limit responses.

### Rollback and recovery

- **Keep public traffic behind `503`** (Phase 1 state) while diagnosing or
  rolling back Phase 2 changes.
- **Application-only rollback:** Revert `gitops/prod/` to the prior commit (or
  frontend image/config) while keeping `ingresses-maintenance.yaml` active,
  deploy, and re-verify before restoring `ingresses.yaml`.
- **Redis minor-version downgrade (`8.12.2` → `8.8.0`):** Do not assume an
  image-only downgrade is compatible with AOF/RDB files written by `8.12.2`.
  Because CDCP sessions are ephemeral (20-minute TTL) and public users are
  blocked by the `503` maintenance page, the approved recovery procedure is to
  clear Redis `/data` (or run `FLUSHALL` and clear persistence files) under the
  `503` window before reverting the Redis StatefulSet manifests and restarting
  the pods. Do not delete the `audit-logs` PVC.

### Redis cold start (new cluster or complete outage only)

1. Keep traffic and writers stopped. Confirm all Redis and Sentinel processes
   are offline, including any isolated nodes. A discovery timeout alone is
   not proof of an outage. Never bootstrap during a rolling restart or partition.
2. With the StatefulSet scaled to zero, verify the authoritative PVC using
   the last known primary and persistence data. If uncertain, stop and escalate.
   For new, empty volumes choose `redis-0`.
3. Through the approved GitOps process, temporarily set `BOOTSTRAP_PRIMARY`
   in `spec.template.spec.initContainers[name=init].env` on the `redis`
   StatefulSet to that exact pod name (for example, `redis-2`). Restore three
   replicas. After 90 seconds of complete Sentinel silence only the designated
   pod may start as primary. Earlier pods can start as replicas while it starts.
   Conflicting replies or failover block this fallback even if replies later stop.
4. Verify exactly one primary, two connected replicas, Sentinel agreement and
   `sentinel ckquorum myprimary`. Remove `BOOTSTRAP_PRIMARY` immediately and
   repeat verification after the resulting rolling restart before restoring traffic.

## Secret Management

For `REDIS_PASSWORD`, follow the [Redis Sentinel password rotation procedure](../README.md#redis-sentinel-password-rotation)
before changing Vault. A Reloader rolling restart cannot rotate this credential.

External Secrets Operator creates and populates the `frontend`, `oauth-proxy`,
and `redis` Secrets from Vault through `vault-backend`. Their `ExternalSecret`
resources retain the default `creationPolicy: Owner`; this root does not
generate empty Secret placeholders. ConfigMap generators remain unchanged.

Production uses no environment suffix. Workload Secret references match the
operator's target names directly, and Stakater Reloader
(`secret.reloader.stakater.com/auto: 'true'`) restarts `frontend` and `redis`
workloads when their Secrets change.

## Pod CPU limits

Production Deployments and StatefulSets omit `limits.cpu` while keeping
`requests.cpu`, `requests.memory`, and `limits.memory`. Linux CFS CPU quotas
can throttle short bursts (for example, Redis Sentinel or Node.js event-loop
work) even when the node has idle CPU. Retaining `requests.cpu` preserves
scheduling guarantees, Linux CPU shares under contention, and `frontend`
`HorizontalPodAutoscaler` utilization targets (`hpas.yaml`). Retaining
`limits.memory` prevents a leaking container from starving the node.

- `reloader` in `deployments.yaml` omits the `GOMAXPROCS` `resourceFieldRef`
  that previously referenced `limits.cpu`.

## Audit log archiving (Fluentd)

`fluentd-archiver` (`deployments.yaml`, `strategy: Recreate`) receives forwarded
audit events on TCP `24224` and writes daily UTC archives to
`/logs/audit-YYYY-MM-DD.log.gz` on the `32Gi` `ReadWriteOnce` `audit-logs` PVC:

- `configs/fluentd-archiver/fluentd.conf` uses `append true`, `compress gzip`,
  and a file-backed buffer isolated at `/logs/buffer` (`timekey 1d`,
  `timekey_use_utc true`, `flush_mode interval`, `flush_interval 5m`,
  `flush_at_shutdown true`, `chunk_limit_size 32m`, `total_limit_size 1g`).
- Appended `.log.gz` archives are RFC 1952 concatenated multi-member gzip
  streams. Read them with tools that support multi-member gzip (`gzip -dc`,
  `gunzip`, `zcat`, `zgrep`), or re-pack into a single-member `.gz` before
  sharing with external audit tools that stop after the first member.
- `terminationGracePeriodSeconds: 60` gives `flush_at_shutdown true` headroom to
  finish compressing and appending staged chunks on pod stop.
