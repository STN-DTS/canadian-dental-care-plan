[← Back to main README](../../README.md)

# Dev Overlay

Development environment for the Canadian Dental Care Plan.

| Property    | Value                        |
| ----------- | ---------------------------- |
| Cluster     | `dts-dev-sced-rhp-spoke-aks` |
| Tier        | nonprod                      |
| Name suffix | `-dev`                       |

## Base Components

- Frontend
- OAuth Proxy (`base/oauth-proxy`)
- Redis Sentinel (`base/redis-sentinel`, 3 pods: 1 primary + 2 replicas)

## Additional Resources

- External secrets (HashiCorp Vault)
- Ingress

## Patches

- `patches/deployments.yaml` — Configures frontend environment secret/config references and reloader annotation

## Configuration Overrides

- `configs/frontend/config.conf` — Environment-specific frontend settings
- `configs/oauth-proxy/config.conf` — Environment-specific OAuth proxy overrides
- OAuth proxy Secret populated from Vault by External Secrets Operator
