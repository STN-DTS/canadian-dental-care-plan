# Bruno (OpenCollection) Pilot for Nonprod Interop APIs

Shared, git-tracked **OpenCollection 1.0.0 YAML** requests for calling nonprod Interop and vendor APIs inside VS Code (using the official MIT **[Bruno VS Code extension](https://marketplace.visualstudio.com/items?itemName=bruno-api-client.bruno)**) or Bruno Desktop, with **in-memory HashiCorp Vault secret loading (no `.env` file on disk)**, **collection-scoped Squid proxy routing**, and **ephemeral prompt inputs (`{{?…}}`)**.

## Prerequisites

1. Install the recommended VS Code extension: **`bruno-api-client.bruno`** (listed in [`.vscode/extensions.json`](../.vscode/extensions.json)).
2. Install the [HashiCorp Vault CLI](https://developer.hashicorp.com/vault/install) (`vault`) and configure `VAULT_ADDR` locally (kept out of git, matching `NONPROD_VAULT_URL` in CI):
   - **macOS (`zsh`)**: add `export VAULT_ADDR="https://<nonprod-vault-host>"` to `~/.zprofile`.
   - **Linux / WSL (`bash` / `zsh` / `fish`)**: add `export VAULT_ADDR="https://<nonprod-vault-host>"` to `~/.bash_profile`, `~/.zprofile`, or `~/.profile` (or `set -Ux VAULT_ADDR "https://<nonprod-vault-host>"` in `fish`).
   - **Windows**: set a User environment variable `VAULT_ADDR` (e.g. `setx VAULT_ADDR "https://<nonprod-vault-host>"`).
   - **Any OS (Bruno UI alternative)**: set `VAULT_ADDR` in a Bruno **Global Environment** (works across all shells without touching OS profiles).
   - Both the **`Vault login (OIDC)`** task and Bruno's `before-request` loader automatically check `process.env.VAULT_ADDR`, Bruno Global Environment, and your OS/login shell profile (no VS Code Server restart required).
3. Have `kubectl` configured for the nonprod AKS cluster (`dts-dev-sced-rhp-spoke-aks`) with `pods/portforward` permission in `canada-dental-care-plan` (see [RAOIDC & Squid proxy guide](../frontend/other/docs/raoidc-local-testing-with-squid-proxy.md)).
4. Node.js 26 (matching root `package.json`).

## Quick start

1. **Authenticate to HashiCorp Vault** (once per session):
   - Run VS Code task **`Vault login (OIDC)`** (`Terminal > Run Task...`), or run `vault login -method=oidc -no-print`.
2. **Start the Squid proxy tunnel**:
   - Run VS Code task **`Squid proxy tunnel (nonprod :3128)`** (`Terminal > Run Task...`).
   - Proxy settings are configured only on the Interop collection ([`opencollection.yml`](./collections/interop/opencollection.yml)), leaving VS Code's global `http.proxy` untouched.
3. **Open the collection in Bruno and enable Developer Mode**:
   - Open [`bruno/collections/interop`](./collections/interop) in the Bruno VS Code sidebar (or open [`bruno/workspace.yml`](./workspace.yml) in Bruno Desktop).
   - Select **Developer Mode** for the `Interop` collection when prompted (or in Collection Settings -> JavaScript Sandbox). Safe Mode's QuickJS sandbox blocks Node.js `child_process`, which the collection `before-request` script needs to invoke `vault kv get`.
4. **Select an Interop stream environment and send a request**:
   - Choose `INT - Stream1`, `UAT - Stream1`, `UAT - Stream2`, `UAT - Stream3`, `UAT - Stream4`, or `PRF - Stream1` and click **Send**.
   - The collection `before-request` script in [`opencollection.yml`](./collections/interop/opencollection.yml) calls [`lib/vault-secrets.cjs`](./collections/interop/lib/vault-secrets.cjs), pulls only the allowlisted secrets for that stream from HashiCorp Vault into Bruno's in-memory runtime variables (`bru.setVar`), and caches them in memory for 5 minutes (override with `BRUNO_VAULT_CACHE_TTL_MS=0` to disable caching).
   - Switching environments automatically evicts the previous stream's runtime secrets and resets the cached EWDU OAuth2 token.

## Ephemeral inputs (`{{?…}}` prompt variables)

Requests that need an applicant/client identifier or ad-hoc input (such as [`Get evidentiary documents.yml`](./collections/interop/CDCP/Get%20evidentiary%20documents.yml) and [`Upload document (EWDU).yml`](<./collections/interop/CDCP/Upload%20document%20(EWDU).yml>)) use Bruno **prompt variables** like `{{?ClientId (UUID)}}`:

- When you click **Send**, Bruno opens a dialog asking for each value and substitutes it for that single execution only.
- Values are **never persisted** to the YAML file, environment file, or git.
- You can still temporarily override a request variable in Bruno's **Vars** tab if you want to reuse a test ID across multiple calls during a session—just avoid saving PII back to tracked files.

## Interop stream environments

Environments are keyed by **Interop stream** rather than CDCP application overlay so shared streams map cleanly:

| Bruno environment | `VAULT_STREAM` | Nonprod overlays using it | Vault secrets loaded in memory                             |
| ----------------- | -------------- | ------------------------- | ---------------------------------------------------------- |
| `INT - Stream1`   | `int-stream1`  | `int1`, `isams`           | APIM key, GC Notify key, EWDU OAuth (`client_credentials`) |
| `UAT - Stream1`   | `uat-stream1`  | `uat1`, `staging`         | APIM key, GC Notify key, EWDU OAuth, EWDU body credentials |
| `UAT - Stream2`   | `uat-stream2`  | `uat2`                    | APIM key, GC Notify key                                    |
| `UAT - Stream3`   | `uat-stream3`  | `int2`                    | APIM key, GC Notify key                                    |
| `UAT - Stream4`   | `uat-stream4`  | `otto`                    | APIM key, GC Notify key                                    |
| `PRF - Stream1`   | `prf-stream1`  | `perf`                    | APIM key, GC Notify key, EWDU OAuth                        |

### Migrating to stream-scoped Vault paths

All Vault paths and exported secret properties live in one table: `STREAM_VAULT_MAPPINGS` in [`bruno/collections/interop/lib/vault-secrets.cjs`](./collections/interop/lib/vault-secrets.cjs). When Interop credentials move out of `overlays/*` into dedicated nonprod stream paths, update only that table and its tests in [`bruno/vault-secrets.test.ts`](./vault-secrets.test.ts).

## Security & pilot verification notes

- **Current VS Code extension proxy caveat (`bruno-api-client.bruno` `6.1.0`)**: Collection and system proxy routing are currently broken in `bruno-vscode` `6.1.0` (`Invalid proxy authorization` / Axios `httpsAgent` ignoring `config.proxy`), tracked upstream in [usebruno/bruno-vscode#125](https://github.com/usebruno/bruno-vscode/issues/125) with a fix in [usebruno/bruno-vscode#126](https://github.com/usebruno/bruno-vscode/pull/126). Until that fix releases, open [`bruno/workspace.yml`](./workspace.yml) in **Bruno Desktop** to execute proxied Interop requests.
- **Windows Tailscale + WSL2 networking**: If your AKS cluster is only reachable through Tailscale on Windows and you run `kubectl.exe port-forward` on Windows, **Bruno Desktop (Windows)** reaches `localhost:3128` directly. In WSL2's default NAT mode, Windows `localhost:3128` is not reachable from inside WSL; to reach Windows `localhost:3128` (and Windows Tailscale routes) from VS Code Remote-WSL, enable `networkingMode=mirrored` under `[wsl2]` in `C:\Users\<you>\.wslconfig` and run `wsl --shutdown`.
- **No plaintext `.env` file in the workspace**: Secrets are populated strictly via `bru.setVar` (in-memory runtime variables, never written to `.env` or environment YAML files) so local tools and AI agents scanning the workspace cannot read persisted secret files.
- **Nonprod fail-closed**: [`vault-secrets.cjs`](./collections/interop/lib/vault-secrets.cjs) allowlists only the six nonprod streams above (rejecting `prod`/`prd-*`), blocks requests to non-allowlisted hosts or `/prd/` paths before contacting Vault, invokes `vault` via `execFile` argument arrays (no shell interpolation), extracts only allowlisted Interop/vendor properties (ignoring `AUTH_JWT_PRIVATE_KEY`, `SESSION_COOKIE_SECRET`, etc.), and clears stale credentials on stream switch or Vault failure.
- **No redirects on credentialed requests**: Pilot requests set `followRedirects: false` so `Ocp-Apim-Subscription-Key` and `Authorization: Bearer` headers are not forwarded across redirects.
- **OAuth2 through Squid**: Once `usebruno/bruno-vscode#126` ships (and in Bruno Desktop), verify [`Scan document (EWDU).yml`](<./collections/interop/CDCP/Scan%20document%20(EWDU).yml>) live against `UAT - Stream1` to confirm Entra ID `client_secret_post` token acquisition succeeds with the collection proxy active.
- **Vault token hygiene**: Run `vault token revoke -self` (or remove `~/.vault-token`) when you finish your session if you want to cut off CLI Vault access as well.
- **Never commit secrets or applicant PII**: `bruno/**/.env*` remains gitignored as defense-in-depth, and all request inputs use `{{?…}}` prompt variables.
