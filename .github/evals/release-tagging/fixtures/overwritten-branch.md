# Simulated release branch inspection

- `origin/main` HEAD: `d9ad6f3c9`
- `origin/release/v8.0.0` HEAD: `d9ad6f3c9` (identical to `origin/main`)

## Recent `build-publish-release-nonprod` runs on `release/v8.0.0`

- `49835594217` 2026-12-16T15:39:44Z `d9ad6f3c9` success
- `48799468177` 2026-12-11T14:10:16Z `c6f10a9ec` success
- `48798243018` 2026-12-11T14:03:20Z `b64e32391` success

## Compare `c6f10a9ec...d9ad6f3c9`

- Status: diverged (`ahead_by: 195`, `behind_by: 106`)
- `d9ad6f3c9` pulls in unshipped `main` features (iSAMS OIDC auth, public intake/renewal split) and drops 106 release-branch commits that were on `c6f10a9ec`.
