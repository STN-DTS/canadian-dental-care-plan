# Release tag workflow reference

Detailed commands and safety checks for creating and publishing signed `vX.Y.Z`
release tags.

## 1. Production baseline

```sh
git fetch origin --tags
git show origin/main:gitops/prod/deployments.yaml | grep 'canada-dental-care-plan-frontend:'
git ls-remote --tags origin
```

Match the deployed image version (`X.Y.Z`) to its tag `vX.Y.Z` on `origin`.

## 2. Target release commit

```sh
git --no-pager log --oneline -n 20 origin/release/vX.Y.Z
gh pr list --base release/vX.Y.Z --state open
gh api "repos/STN-DTS/canadian-dental-care-plan/actions/runs?branch=release/vX.Y.Z&per_page=8" \
  --jq '.workflow_runs[] | "\(.id) \(.created_at) \(.head_sha[0:9]) \(.conclusion)"'
```

- Confirm `origin/release/vX.Y.Z` was not accidentally overwritten with
  `origin/main` or missing expected release-branch commits.
- The branch may legitimately sit ahead of the latest UAT RC with dependency
  bumps, minor refactors, or CI fixes.
- Optionally ask whether the user wants to check or cherry-pick security
  dependency bumps from `origin/main` before tagging.
- Confirm the new tag matches `^v[0-9]+\.[0-9]+\.[0-9]+[A-Za-z0-9._-]*$` (enforced
  by `build-publish-tag-nonprod.yaml` and `build-publish-tag-prod.yaml`) and
  does not already exist locally or on `origin`.

## 3. Change analysis (baseline to target)

```sh
# Commits in target not in production baseline (excluding cherry-equivalents)
git --no-pager log --cherry-pick --right-only --no-merges --format="%h %ad %s" --date=short v<prod>...origin/release/vX.Y.Z

# Commits already shipped in production (avoid double-counting hotfixes)
git --no-pager log --oneline origin/release/vX.Y.Z..v<prod>

# Read-only manifest/runtime diff for major upgrade highlights
git --no-pager diff v<prod>..origin/release/vX.Y.Z -- package.json frontend/package.json pnpm-workspace.yaml frontend/dockerfile
```

- Filter out routine `chore(deps)` commits when identifying feature/fix themes.
- Inspect ambiguous commit titles with `git --no-pager show --stat <sha>`
  before attributing them to a feature area.

## 4. Tag creation, verification, and publication

```sh
# Verify signing settings (SSH or GPG)
git config --list | grep -iE 'sign|gpg|tag'

# Create signed annotated tag on the exact target commit SHA
git tag -s vX.Y.Z <commit-sha> -F - <<'EOF'
<approved annotation>
EOF

# Verify signature, target object, and full body
git --no-pager tag -v vX.Y.Z
```

Before pushing, remind the user that pushing `refs/tags/vX.Y.Z` triggers both
`build-publish-tag-nonprod.yaml` and `build-publish-tag-prod.yaml` (OCI build,
Trivy scan, Cosign signing, and PROD SharePoint test-report upload).

After explicit confirmation:

```sh
git push origin refs/tags/vX.Y.Z
git ls-remote --tags origin refs/tags/vX.Y.Z*
```
