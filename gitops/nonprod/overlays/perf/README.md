[← Back to main README](../../README.md)

# Perf Overlay

Performance testing environment for the Canadian Dental Care Plan.

| Property    | Value                        |
| ----------- | ---------------------------- |
| Cluster     | `dts-dev-sced-rhp-spoke-aks` |
| Tier        | nonprod                      |
| Name suffix | `-perf`                      |

## Base Components

- Frontend
- Fluentd Archiver
- Redis Sentinel (`base/redis-sentinel`, 3 pods: 1 primary + 2 replicas)

## Additional Resources

- External secrets (HashiCorp Vault)
- Horizontal Pod Autoscaler (HPA)
- Ingress

## Patches

- `patches/deployments.yaml` — Adds OAuth proxy and fluentd sidecars to the frontend deployment
- `patches/services.yaml` — Service customizations

## Configuration Overrides

- `configs/frontend/config.conf` — Environment-specific frontend settings
- `configs/frontend-fluentd/fluentd.conf` — Fluentd forwarding rules
- `configs/redis/replica.conf`, `configs/redis/sentinel.conf` — Redis Sentinel HA configuration
- OAuth proxy Secret populated from Vault by External Secrets Operator

## Notes

This environment includes auto-scaling (HPA) and audit logging (fluentd) to simulate production-like load conditions.

Perf runs the same frontend image as UAT1. The frontend writes audit files to
`/app/logs`, and the Fluentd sidecar reads them from the shared `audit-logs`
volume at `/logs`. `AUDIT_LOG_DIRNAME` is set explicitly to override any legacy
live setting pointing to `/home/node/logs`. Document upload uses the mock
provider because perf does not enable the `doc-upload` feature or map EWDU
credentials.
