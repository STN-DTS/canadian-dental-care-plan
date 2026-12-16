---
name: release-tagging
description: 'Create and publish signed `vX.Y.Z` release tags with curated annotations (**WORKFLOW SKILL**). USE FOR: cutting a release tag, drafting tag annotations, comparing a release branch against production, verifying tag signatures, pushing `v*` tags. DO NOT USE FOR: CHANGELOG.md, GitHub Releases, release branches, GitOps bumps.'
---

# Release tagging

Create and publish signed `vX.Y.Z` release tags to `origin`. Pushing `v*`
triggers nonprod and prod publish workflows. See
[workflow](references/workflow.md) and
[annotations](references/annotations.md).

## Workflow

1. **Verify baseline.** Fetch tags, read the prod version in
   `gitops/prod/deployments.yaml` (`origin/main`), and confirm `v<prod>` exists.
2. **Verify target.** Inspect `origin/release/vX.Y.Z` commits, open PRs, and
   `build-publish-release-nonprod` runs to catch an `origin/main` overwrite.
   Post-UAT commits may exist; optionally ask about cherry-picking security
   dependency bumps from `origin/main`. Confirm `vX.Y.Z` is new.
3. **Analyze changes.** Compare `v<prod>...<target>` and `<target>..v<prod>` to
   exclude shipped hotfixes. Filter `chore(deps)`, read manifest diffs only for
   major upgrades, and check ambiguous titles via `git show --stat`.
4. **Draft with user.** Match recent tags and
   [annotations](references/annotations.md); iterate until approved.
5. **Tag and push.** Run `git tag -s vX.Y.Z <sha>`, verify via `git tag -v`,
   warn about triggered workflows, and push after approval.

## Examples

`v7.4.0 - New Features & Bug Fixes`, plain section titles, `- ` bullets.
See [annotations](references/annotations.md#examples).

## Troubleshooting

- **Branch matches `origin/main`:** Stop; check prior release-build run SHAs.
- **Signing fails:** Check `user.signingkey`, `gpg.format`, and agent; never
  tag unsigned.
- **Tag exists on `origin`:** Never move published tags; cut the next patch.
