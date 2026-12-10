[← Back to main README](../../README.md)

# Int2 Overlay

Integration environment 2 for the Canadian Dental Care Plan.

| Property    | Value                        |
| ----------- | ---------------------------- |
| Cluster     | `dts-dev-sced-rhp-spoke-aks` |
| Tier        | nonprod                      |
| Name suffix | `-int2`                      |

## Base Components

- Frontend
- OAuth Proxy (`base/oauth-proxy`)
- Redis Standalone (`base/redis-standalone`, 1 pod, no Sentinel)

## Additional Resources

- External secrets (HashiCorp Vault)
- Ingress

## Patches

- `patches/deployments.yaml` — Pins the frontend image and configures frontend secret/config references and legacy log mount

## Configuration Overrides

- `configs/frontend/config.conf` — Environment-specific frontend settings
- `configs/oauth-proxy/config.conf` — Environment-specific OAuth proxy overrides
- OAuth proxy Secret populated from Vault by External Secrets Operator
