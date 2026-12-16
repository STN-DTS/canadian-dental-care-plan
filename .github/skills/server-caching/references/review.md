# Server caching review and testing

Verification checklist and testing rules for server-side caches in
`frontend/app/.server/`.

## Testing rules

- Test with real caching behavior: equivalent keys hit, different keys miss,
  expiry and factory failures trigger fresh reads, and serialization preserves
  public types.
- Service tests must use the shared isolated `createTestCacheFactory()` helper
  rather than global-cache module mocks.
- Use the opt-in Redis integration test to verify independent pod-like
  processes, invalidation, reconnects, and privacy.
- Remember that BentoCache's native cold-miss lock is per process; it is not a
  distributed mutex.

## Review checklist

- Cache mode, names, capacities, and TTLs are explicit.
- Keys are normalized, complete, and free of raw request identifiers.
- Public types survive JSON round trips; local class identity is preserved in
  `createLocalCache`.
- Cache-backed APIs and consumers consistently await native BentoCache methods.
- Health checks are pod-local (`mode: 'memory'`), return a non-`undefined`
  marker, avoid stale grace by default, and keep failures visible.
- Audit and other access side effects run outside factories so they execute on
  cache hits.
- Shared caches reuse the existing Redis singleton and invalidate peer L1
  entries.
- Diagnostics emit no request-dependent keys, payloads, or unapproved log
  attributes.
- Relevant tests pass; unavailable Redis/Sentinel verification is reported.
