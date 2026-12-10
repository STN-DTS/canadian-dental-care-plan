[← Back to main README](../../README.md)

# UAT2 Overlay

User acceptance testing environment 2 for the Canadian Dental Care Plan.

| Property    | Value                        |
| ----------- | ---------------------------- |
| Cluster     | `dts-dev-sced-rhp-spoke-aks` |
| Tier        | nonprod                      |
| Name suffix | `-uat2`                      |

## Base Components

- Frontend
- OAuth Proxy (`base/oauth-proxy`)
- Maintenance
- Redis Standalone (`base/redis-standalone`, 1 pod, no Sentinel)

## Additional Resources

- External secrets (HashiCorp Vault)
- Ingress

## Patches

- `patches/deployments.yaml` — Pins the frontend image and configures frontend secret/config references and legacy log mount
- `patches/deployments-maintenance.yaml` — Maintenance page deployment overrides

## Configuration Overrides

- `configs/frontend/config.conf` — Environment-specific frontend settings
- `configs/oauth-proxy/config.conf` — Environment-specific OAuth proxy overrides
- OAuth proxy Secret populated from Vault by External Secrets Operator

## Notes

Includes maintenance page support for testing downtime scenarios.

### Enabling maintenance mode

1. In `kustomization.yaml`, comment out `./ingresses.yaml`
2. Uncomment `./ingresses-maintenance.yaml`
