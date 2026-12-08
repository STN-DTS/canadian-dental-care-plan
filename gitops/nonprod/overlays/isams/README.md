[← Back to main README](../../README.md)

# iSAMS Overlay

Nonproduction integration environment for validating iSAMS OIDC (`AUTH_PROVIDER=isams`) and AccountMapper against Interop int/stream1.

| Property    | Value                        |
| ----------- | ---------------------------- |
| Cluster     | `dts-dev-sced-rhp-spoke-aks` |
| Tier        | nonprod                      |
| Name suffix | `-isams`                     |

## Base Components

- Frontend
- Redis

## Additional Resources

- External secrets (HashiCorp Vault)
- Ingress

## Patches

- `patches/deployments.yaml` — Pins the frontend image and adds the OAuth proxy sidecar to the frontend deployment
- `patches/services.yaml` — Service customizations

## Configuration Overrides

- `configs/frontend/config.conf` — Configures `AUTH_PROVIDER=isams`, iSAMS OIDC settings (example issuer host until registration handoff), and `INTEROP_ACCOUNT_MAPPER_PROVIDER=default` pointing to AccountMapper DEV
- `configs/redis/replica.conf`, `configs/redis/sentinel.conf` — Redis HA configuration
- `configs/oauth-proxy/config.conf` — OAuth proxy configuration for `cdcp-isams.dev-dp.dts-stn.com`

## Required Vault Properties (`overlays/isams`)

Before deploying this overlay, ensure the following properties exist in HashiCorp Vault under `overlays/isams` (alongside the shared overlay properties copied from `cdcp-dev`, with `INTEROP_API_SUBSCRIPTION_KEY` mapped for Interop int/stream1):

- `AUTH_ISAMS_SIGNING_PRIVATE_KEY` — RSA-2048+ signing key (`-sig`, mapped to `AUTH_JWT_PRIVATE_KEY`)
- `AUTH_ISAMS_CLIENT_ID` — iSAMS client ID
- `AUTH_ISAMS_PRIVATE_KEY_ID` — iSAMS signing key ID (`kid`)
- `AUTH_ISAMS_ENCRYPTION_PRIVATE_KEY` — Separate RSA-2048+ encryption key (`-enc`) for UserInfo JWE decryption
- `INTEROP_ACCOUNT_MAPPER_SUBSCRIPTION_KEY` — Optional; uncomment in `external-secrets.yaml` once APIM sits in front of AccountMapper
