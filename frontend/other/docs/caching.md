# Server-side caching

This document explains **which caching layer to choose** and the **privacy and operational boundaries** for server-side caching in `frontend/app/.server/`. For implementation mechanics, logging allowlists, and test commands, see [CONTRIBUTING.md](../../CONTRIBUTING.md#server-side-caching).

## Choosing a layer

| Layer                                | Scope & lifecycle                                                                                                       | Use for                                                                                                                                          | Do not use for                                                                                                                                     |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| **BentoCache (`mode: 'shared'`)**    | Shared across pods via L1 memory + Redis L2 + Pub/Sub; expires by TTL; namespaced by `BUILD_VERSION`                    | Shareable reference/lookup data and public metadata (e.g., OIDC metadata, RUM script)                                                            | User-bound PII or per-client eligibility data that must clear on logout, user street addresses, large binary/base64 payloads, auth secrets, writes |
| **BentoCache (`mode: 'memory'`)**    | Pod-local memory LRU; expires by TTL                                                                                    | Dependency health checks so each pod reports its own connectivity                                                                                | Shareable API responses that should be reused across pods                                                                                          |
| **Local cache (`createLocalCache`)** | Pod-local memory LRU with serialization disabled; retains class/object identity                                         | Bounded pure computations and reusable non-JSON instances (e.g., application years, build info)                                                  | Cross-pod data or remote API responses that benefit from L2 sharing                                                                                |
| **Session-scoped storage**           | Isolated to `session.id` in Redis/memory; deleted on logout/regenerate (see [session-storage.md](./session-storage.md)) | Multi-step flow state and user-scoped Power Platform/CCT reads (e.g., applicant, eligibility, letters, evidentiary documents)                    | Cross-user reference data                                                                                                                          |
| **No cache**                         | Live upstream call per request                                                                                          | Mutations/writes, one-time anti-bot tokens (hCaptcha), session revocation checks, user address correction, and large PII documents (letter PDFs) | High-frequency static reference lookups                                                                                                            |

Inspect `cacheFactory.getGlobalCache` / `createLocalCache` call sites in `app/.server/` and `createSessionStorageConfigs()` in [`session-storage-registry.ts`](../../app/.server/routes/data/session-storage-registry.ts) for the current list of cached services.

## Privacy and security boundaries

- **Hashing keys is not anonymization.** `cacheKey(...)` prevents raw identifiers from appearing in Redis keys, but the cached **value** is still stored in shared L1 memory and Redis L2. If the payload contains sensitive user PII (such as street addresses or full documents), keep it out of the global shared cache—either use session-scoped storage or leave it uncached.
- **Keep credentials pod-local.** OAuth client-credentials tokens are held in dedicated pod-local memory with strict expiry/refresh deadlines rather than shared Redis cache.
- **Preserve audit and access side effects.** Keep `auditService.createAudit(...)` and authorization checks **outside** `getOrSet` factories so they still execute on cache hits.
- **Never cache fallback or failure states.** Let transient upstream errors propagate out of `getOrSet` so failures remain visible and retriable instead of poisoning Redis.

## Operational invariants

- **Version-scoped cache keys vs. stable session keys.** Global cache prefixes include `OTEL_SERVICE_NAME`, `OTEL_ENVIRONMENT`, and `BUILD_VERSION` so new releases automatically isolate cache entries. Session storage intentionally omits `BUILD_VERSION` so deployments do not log users out.
- **Entry count, not byte size.** `maxItems` bounds the number of L1 entries, not memory bytes; avoid caching large payloads (such as base64 PDFs) in BentoCache.
- **Reuse the Redis singleton.** Shared caches attach to the application Redis singleton only if it already exists and never initialize Redis themselves. Without Redis, they degrade to memory-only L1.
- **Per-process cold-miss locking.** BentoCache deduplicates concurrent cold misses within a single pod, not across pods.
- **Detached background refreshes and lazy initialization.** `GlobalCacheRegistry` detaches lazy cache/Pub-Sub initialization and `getOrSet()` detaches `grace`-enabled factories via `runOutsideRequestContext` (see [middleware.md](./middleware.md#detaching-background-and-shared-work-runoutsiderequestcontext)). Do not read request-scoped `AsyncLocalStorage` context inside `grace`-enabled cache factories; foreground cold-miss `AppError`s are re-stamped with the caller's `correlationId` by `getOrSet()`.
- **JSON-only shared payloads.** Store plain JSON-compatible DTOs in `mode: 'shared'` caches and reconstruct `Map`s, Effect `Option`s, or localized views outside the cache.

## Code entry points

- [`cache-factory.ts`](../../app/.server/caching/cache-factory.ts) — `CacheFactory` (`getGlobalCache`, `createLocalCache`)
- [`cache.ts`](../../app/.server/caching/cache.ts) — `getOrSet`, `cacheKey`, and `GlobalCache`
- [`local-cache.ts`](../../app/.server/caching/local-cache.ts) — isolated non-serializing memory caches
- [`session-storage.md`](./session-storage.md) — session-scoped storage architecture and invalidation rules
