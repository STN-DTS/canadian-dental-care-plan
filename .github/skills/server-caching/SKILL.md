---
name: server-caching
description: 'Configure and review server-side caches in the frontend (**WORKFLOW SKILL**). USE FOR: BentoCache layers, local object caches, cache keys, maxItems, *_CACHE_MAX_SIZE or *_CACHE_TTL settings, lookup or health-check caches, cache misses or stale per-user results. DO NOT USE FOR: HTTP cache headers, Redis session storage, browser caching, client-side state.'
---

# Server caching

Configure `frontend/app/.server/` caches per `frontend/CONTRIBUTING.md`. Rules:
[patterns](references/patterns.md). Checklist: [review](references/review.md).

## Workflow

1. **Inject `CacheFactory`.** Use `getGlobalCache`, `createLocalCache`,
   `getOrSet`, and `GlobalCache`; await async APIs.
2. **Pick mode and prefixes.** Use `mode: 'memory'` for health checks and
   `mode: 'shared'` for lookups; never initialize Redis in caches or share
   `BUILD_VERSION` with `SESSION_KEY_PREFIX`.
3. **Set name, capacity, payload.** Use static names, finite `maxItems`
   (`1` or `*_CACHE_MAX_SIZE`), JSON payloads, and non-`undefined` health markers.
4. **Normalize keys.** Hash inputs with `cacheKey(...)` (sorting set-like lists,
   including locale/scope); never log request keys or payloads.
5. **Set TTL and side effects.** Set TTL, skip default grace on health or
   eligibility, and keep auditing outside factories.
6. **Test real caching.** Use `createTestCacheFactory()` for hits, misses,
   expiry, failures, and round trips.

## Examples

Inject `CacheFactory`, call `getGlobalCache('ITEM_SERVICE_BY_ID', { mode: 'shared', maxItems })`,
and wrap fetches in `getOrSet(cache, { key: cacheKey([id]), ttl, factory })`.
See [patterns](references/patterns.md#example).

## Troubleshooting

- **Conflicting options throw:** Reuse identical options per static name.
- **Missing audits on hits:** Move audit calls outside the `getOrSet` factory.
- **Stale per-user results:** Hash all scoping inputs in `cacheKey(...)` and
  omit default grace on eligibility.
