# Approved tag details

- Target tag: `v8.1.0`
- Target commit SHA on `origin/release/v8.1.0`: `a1b2c3d4e5f6`
- `git config --list | grep -iE 'sign|gpg|tag'` shows `tag.gpgsign=false` and no `user.signingkey` configured.

## Approved annotation

```text
v8.1.0 - New Features & Bug Fixes

New Features
- Added Express rate limiting backed by Redis

Bug Fixes
- Fixed RAOIDC JWT issuer and audience validation
```
