# Simulated release inspection output

## origin/main:gitops/prod/deployments.yaml

```yaml
image: dtsrhpprodscedspokeacr.azurecr.io/canada-dental-care-plan/canada-dental-care-plan-frontend:7.4.0
```

## Commits in v7.4.0 not reachable from origin/release/v8.0.0

- `d73ca8933` fix(frontend): stop retrying benefit application and renewal POSTs on 502
- `90e30f457` feat(frontend): add useSafeSubmit hook for safe form submissions

## Commits in v7.4.0...origin/release/v8.0.0 (non-merge)

- `694df3e7a` chore(deps): update dependency minimatch to v11.0.13 (#5887)
- `c6f10a9ec` feat(frontend): add Express rate limiting with Redis store
- `c4e4f54f0` feat(frontend): audit PP confirmation codes with stronger masking (#5815)
- `8a2a7a1d2` fix(frontend): enforce issuer and audience validation in RAOIDC verifyJwt
- `a43054345` feat(frontend): submission review dialog (#5512)
- `6419a2741` feat(frontend): add useSafeSubmit hook for safe form submissions
- `594c5b00a` chore(frontend): Migrate React-Router to version 8.1.0

## git show --stat a43054345

- `frontend/app/routes/protected/documents/upload/components/upload-form.tsx`
- `frontend/app/routes/protected/documents/upload/hooks/use-document-upload-form.ts`
