[← Back to main README](../../README.md)

# Staging Overlay

Staging (production-like) environment for the Canadian Dental Care Plan.

| Property    | Value                        |
| ----------- | ---------------------------- |
| Cluster     | `dts-dev-sced-rhp-spoke-aks` |
| Tier        | nonprod                      |
| Name suffix | `-staging`                   |

## Base Components

- Error Pages (404)
- Frontend
- OAuth Proxy (`base/oauth-proxy`)
- Fluentd Archiver
- Redis Sentinel (`base/redis-sentinel`, 3 pods: 1 primary + 2 replicas)

## Additional Resources

- External secrets (HashiCorp Vault)
- Horizontal Pod Autoscaler (HPA)
- Ingress

## Patches

- `patches/deployments.yaml` — Pins the frontend image and adds the fluentd sidecar to the frontend deployment

## Configuration Overrides

- `configs/frontend/config.conf` — Environment-specific frontend settings
- `configs/frontend-fluentd/fluentd.conf` — Fluentd forwarding rules
- `configs/oauth-proxy/config.conf` — Environment-specific OAuth proxy overrides
- OAuth proxy Secret populated from Vault by External Secrets Operator

## Notes

The most production-like nonprod environment. Includes error pages, audit logging (fluentd), and auto-scaling (HPA).
A commented `ingresses-renew-error-404.yaml` resource is available to serve renewal-specific 404 pages.
