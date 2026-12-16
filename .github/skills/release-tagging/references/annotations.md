# Release tag annotation format

Conventions for curated release tag annotations matching recent repository tags.

## Inspect recent tags

```sh
git --no-pager tag -l --sort=-creatordate | head -n 5
git --no-pager cat-file -p <latest-tag>
```

## Structure

- **Header:** `vX.Y.Z - <Section 1> & <Section 2> ...` joining only the
  included section names in canonical order:
  1. `New Features`
  2. `Bug Fixes`
  3. `Refactoring`
  4. `Chores`
  5. `Docs`
- **Section titles:** Plain text on their own line (no `#` markdown heading, no
  trailing colon), separated from the previous section by a single blank line.
- **Items:** Concise `- ` bullets describing high-level user-facing, runtime,
  security, or architecture changes worth noting.

## Curation rules

- Summarize by theme rather than copying commit messages 1:1.
- Exclude changes already shipped in the production baseline tag (`v<prod>`),
  such as hotfixes originally committed on a prior release branch.
- Exclude routine Renovate dependency churn, internal CI tweaks, and nonprod
  GitOps image bumps unless the user asks to include them.
- Group major framework, runtime, or toolchain upgrades (for example React
  Router, React, Node.js, pnpm, TypeScript, Distroless base images) into brief
  `Chores` or `Refactoring` bullets.
- Do not edit `CHANGELOG.md` (retired after `v5.5.0`) or create a GitHub
  Release unless explicitly requested.

## Examples

### Patch or minor release

```text
v7.4.0 - New Features & Bug Fixes

New Features
- Added useSafeSubmit hook for safe form submissions

Bug Fixes
- Stopped retrying benefit application and renewal POST requests on HTTP 502 responses to prevent duplicate submissions
- Bounded micro-memoize cache sizes for lookups, client eligibility, and application year
- Added expiration TTL to the cached Dynatrace RUM script
```

### Patch release with chores and docs

```text
v7.3.1 - Bug Fixes & Chores & Docs

Bug Fixes
- Fixed stale children leaking into adult benefit application mapper
- Fixed applicant SIN source for uniqueness checks based on intake vs renewal context

Chores
- Bumped Node to v26 and updated Node engine requirement to >=26.0.0
- Updated frontend dependencies

Docs
- Added comprehensive application routes reference documentation
```
