---
name: server-caching
description: '**WORKFLOW SKILL** Add or review server-side caches in the frontend. USE FOR: BentoCache layers, local object caches, cache keys, maxItems, *_CACHE_MAX_SIZE or *_CACHE_TTL settings, lookup or health-check caches, cache misses or stale per-user results. DO NOT USE FOR: HTTP cache headers, Redis session storage, browser caching, client-side state.'
---

# Server caching

Applies to `frontend/app/.server/`. Follow
[CONTRIBUTING](../../../frontend/CONTRIBUTING.md#server-side-caching).

## Workflow

1. Inject `CacheFactory` from `caching/cache-factory.ts` into injectable
   classes. Use `getGlobalCache` and `createLocalCache` (`{ maxItems, ttl? }`)
   through that factory; use `getOrSet` from `caching/cache.ts` for async data
   and the application-owned `GlobalCache` type rather than BentoCache provider
   types in consumers. Use `createLocalCache` for isolated native memory-only
   BentoCache stores that preserve class identity with serialization disabled.
   Cache APIs are async; await their consumers rather than casting drivers to
   force synchronous access.
2. Select `mode: 'memory'` for health checks and `mode: 'shared'` for shareable
   reference/lookup data or public metadata (keep per-user PII and per-client
   eligibility in session-scoped storage so it clears on logout/regeneration).
   Shared caches use L1 plus Redis L2 and Pub/Sub when the application Redis
   singleton already exists, otherwise memory L1 only. Caches never initialize
   Redis themselves; lazy provider setup runs detached via
   `runOutsideRequestContext`.
   Prefixes derive from `OTEL_SERVICE_NAME`, `OTEL_ENVIRONMENT` and `BUILD_VERSION`.
   All replicas of a deployment/image must share these values and Redis; never
   use a per-pod instance ID. This version-scoped prefix is only for cache data.
   Session storage must retain its stable `SESSION_KEY_PREFIX` across image
   versions; do not use `BUILD_VERSION` for sessions. If a session data-shape
   change needs incompatible handling, migration or offline deployment is an
   explicit release decision for maintainers, not an automatic key-version
   change.
3. Use static cache names, not request data or namespace separators. Names and
   keys are normalized with Effect `String.configCase` at the cache level, not
   in services. Already-canonical identifiers remain stable. Each name has its
   own L1 LRU; sub-namespaces share that limit.
   Different options for an existing name throw.
4. Set finite `maxItems`: `1` for one list or success marker, a positive
   `*_CACHE_MAX_SIZE` environment setting for request-keyed scenarios. Counts
   limit entries, not bytes; Redis retention is controlled by TTL/server policy.
5. Cache JSON-compatible data. Reconstruct Maps and Effect Options outside the
   cache. Health factories return a success marker, never `undefined`. Preserve
   existing exception contracts with the shared `getOrSet` wrapper.
6. Pass every input that affects the result in `getOrSet`'s `key`
   (`CacheKeyInput`); `getOrSet` hashes keys automatically via `cacheKey` (do
   not pre-wrap keys in `cacheKey(...)` at `getOrSet` call sites):
   - `string` for a single identifier;
   - `readonly string[]` for an ordered positional tuple (exact order and
     duplicates preserved);
   - `ReadonlySet<string>` for an unordered set of distinct identifiers (sorted
     before hashing).
     Include locale or configuration scope when it changes the cached value.
     Hashing identifiers does not anonymize payloads; do not log
     request-dependent keys, payloads or raw errors. Cache diagnostics show only
     explicitly allowlisted static keys in development; all other keys are
     redacted.
7. Set `ttl` per scenario (omitting `ttl` translates to no expiry inside
   `getOrSet`; `0` in `createLocalCache` disables caching). `grace` is opt-in
   according to freshness requirements; do not serve stale health checks by
   default. `getOrSet` detaches `grace`-enabled factories via
   `runOutsideRequestContext` so stale-while-revalidate background refreshes do
   not retain request `AsyncLocalStorage` or OpenTelemetry context (and
   re-stamps foreground cold-miss `AppError`s with the caller's
   `correlationId`) — never read request-scoped ALS inside a `grace` factory.
   Keep audit and other side effects outside factories so they run on hits.
8. Test with real caching behavior: equivalent keys hit, different keys miss,
   expiry and factory failures trigger fresh reads, and serialization preserves
   public types. Use the opt-in Redis integration to verify independent pod-like
   processes, invalidation, reconnects and privacy. The native cold-miss lock is
   per process; it is not a distributed mutex.

## Example

```ts
class ItemService {
  private readonly itemsCache: GlobalCache;

  constructor(
    @inject(TYPES.CacheFactory) cacheFactory: CacheFactory,
    private readonly serverConfig: ServerConfig,
    private readonly repository: ItemRepository,
  ) {
    this.itemsCache = cacheFactory.getGlobalCache('ITEM_SERVICE_BY_ID', {
      mode: 'shared',
      maxItems: serverConfig.LOOKUP_SVC_ITEM_CACHE_MAX_SIZE,
    });
  }

  async fetchItem(id: string): Promise<ItemDto> {
    return await getOrSet(this.itemsCache, {
      key: id,
      ttl: secondsToMilliseconds(this.serverConfig.LOOKUP_SVC_ITEM_CACHE_TTL_SECONDS),
      factory: async () => await this.repository.fetchItem(id),
    });
  }
}
```

## Review checklist

- Cache mode, names, capacities and TTLs are explicit.
- Keys are normalized, complete and free of raw request identifiers.
- Public types survive JSON round trips; local class identity is preserved.
- Cache-backed APIs and consumers consistently await native BentoCache methods.
- Health is pod-local, failures remain visible, and access side effects run on hits.
- Shared caches reuse the Redis singleton and invalidate peer L1 entries.
- Diagnostics contain no request-dependent keys, payloads or unapproved log attributes.
- Service tests use the shared isolated `createTestCacheFactory()` helper
  rather than global-cache module mocks.
- Relevant tests pass; unavailable Redis/Sentinel verification is reported.
