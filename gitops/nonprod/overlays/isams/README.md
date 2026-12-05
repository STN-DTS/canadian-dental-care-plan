[← Back to main README](../../README.md)

# iSAMS Overlay

Nonproduction environment for the iSAMS OIDC **connectivity-only** proof
(`AUTH_PROVIDER=oidc`). It is based on [int1](../int1/README.md) and isolated
from it by name suffix, labels, hostname, Redis instance, and session storage.
It does not sign users in to CDCP, so protected pages stay unavailable.

| Property    | Value                                                                                       |
| ----------- | ------------------------------------------------------------------------------------------- |
| Cluster     | `dts-dev-sced-rhp-spoke-aks`                                                                |
| Tier        | nonprod                                                                                     |
| Name suffix | `-isams`                                                                                    |
| Hostname    | `cdcp-isams.dev-dp.dts-stn.com`                                                             |
| Image       | `canada-dental-care-plan-frontend:0.0.0-dff8d4ec-001fe` (8840, #5775), pinned, not `latest` |

## Base Components

- `../../base/frontend/`
- `../../base/redis/`

## Additional Resources

- External secrets (HashiCorp Vault)
- Ingress. A single public host routes through the OAuth proxy. Unlike int1,
  there is no internal host that bypasses it, because the RAOIDC mock it
  served is disabled here.

## Patches

- `patches/deployments.yaml` — Adds the OAuth proxy sidecar and pins the frontend image
- `patches/services.yaml` — Service customizations

## Configuration Overrides

- `configs/frontend/config.conf` — `AUTH_PROVIDER=oidc` and the iSAMS Test
  settings. The RAOIDC mock (`ENABLED_MOCKS=raoidc`) and `stub-login` are
  disabled, and no `AUTH_RAOIDC_*` settings are set.
- `configs/redis/replica.conf`, `configs/redis/sentinel.conf` — Redis HA
  configuration for `redis-isams`
- `configs/oauth-proxy/config.conf` — Same Entra ID gate as int1. The cookie
  domain is limited to this host.
- Secrets populated from Vault by External Secrets Operator. The iSAMS signing
  key comes from `cdcp-dev` property `ISAMS_OIDC_PRIVATE_KEY`; it is never
  stored in this repository.

## Isolation from int1

| Resource                  | int1                                      | isams                               |
| ------------------------- | ----------------------------------------- | ----------------------------------- |
| Workload names            | `*-int1`                                  | `*-isams`                           |
| Selector label            | `app.kubernetes.io/instance: int1`        | `app.kubernetes.io/instance: isams` |
| Hostnames                 | `cdcp-int1.dev-dp(-internal).dts-stn.com` | `cdcp-isams.dev-dp.dts-stn.com`     |
| Session storage           | Redis `redis-int1`                        | Redis `redis-isams`                 |
| OAuth proxy cookie domain | `cdcp-int1.dev-dp.dts-stn.com`            | `cdcp-isams.dev-dp.dts-stn.com`     |

## Outbound access

The frontend reaches iSAMS (discovery, JWKS and token endpoints) by direct
egress, like int1's other outbound calls. `HTTP_PROXY_URL` is not set because
it applies to every outbound call, including Interop. If direct egress to the
iSAMS Test tenant is blocked, routing through `squid-proxy-shared` would also
proxy Interop and needs its own review.

The connectivity proof does not call AccountMapper. Record the approved
outbound route to the INT1 AccountMapper API for 8841 here once it is
identified.

## Before merging

The `gitops-main-nonprod` workflow discovers and applies every overlay on
`main`, so merging deploys this one. Merge only with normal deployment
approval and after:

- [ ] Replacing the placeholder `AUTH_OIDC_CLIENT_ID` and
      `AUTH_OIDC_PRIVATE_KEY_ID` with the approved iSAMS Test registration, and
      confirming the issuer and client assertion audience (`token-endpoint` or
      `issuer`).
- [ ] Vault contains `cdcp-dev` property `ISAMS_OIDC_PRIVATE_KEY`, an RSA key
      of 2048 bits or more whose public certificate is registered with iSAMS.
- [ ] DNS for the hostname exists, and the `devdpdtsstncom` TLS secret covers it.
- [ ] `https://cdcp-isams.dev-dp.dts-stn.com/auth/callback/oidc` is registered
      with iSAMS as the redirect URI, and
      `https://cdcp-isams.dev-dp.dts-stn.com/oauth/callback` is registered on
      the OAuth proxy's Entra ID app.
- [ ] Direct egress from the cluster to the iSAMS Test tenant is approved.

## Verification

```shell
kubectl kustomize gitops/nonprod/overlays/isams
```

After approved deployment, check `/api/readyz` and confirm that the pod can
reach the iSAMS discovery document. The live PKCE proof is tracked in 8843:
`/auth/login/oidc` starts the flow, and the callback returns
`{"outcome":"connectivity-verified","authenticated":false,...}`.

The build workflow restarts only `frontend-dev` and `frontend-int1`. To pick up
a newer frontend, change the pinned tag here.
