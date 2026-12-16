# Server caching patterns

Detailed design rules for `frontend/app/.server/` caches (see also
`frontend/CONTRIBUTING.md`, section "Server-side caching").

## Factory and cache types

- Inject `CacheFactory` from `caching/cache-factory.ts` into injectable classes.
- Use `getGlobalCache` and `createLocalCache` through that factory; use
  `getOrSet` from `caching/cache.ts` for async data and the application-owned
  `GlobalCache` type rather than BentoCache provider types in consumers.
- Use `createLocalCache` for isolated native memory-only BentoCache stores that
  preserve class identity with serialization disabled.
- Cache APIs are async; await their consumers rather than casting drivers to
  force synchronous access.

## Mode and prefixes

- Select `mode: 'memory'` for health checks and `mode: 'shared'` for suitable
  API responses.
- Shared caches use L1 plus Redis L2 and Pub/Sub when the application Redis
  singleton already exists, otherwise memory L1 only. Caches never initialize
  Redis themselves.
- Prefixes derive from `OTEL_SERVICE_NAME`, `OTEL_ENVIRONMENT`, and
  `BUILD_VERSION`. All replicas of a deployment/image must share these values
  and Redis; never use a per-pod instance ID.
- This version-scoped prefix is only for cache data. Session storage must retain
  its stable `SESSION_KEY_PREFIX` across image versions; do not use
  `BUILD_VERSION` for sessions. If a session data-shape change needs
  incompatible handling, migration or offline deployment is an explicit release
  decision for maintainers, not an automatic key-version change.

## Naming, capacity, serialization, and keys

- Use static cache names, not request data or namespace separators. Names and
  keys are normalized with Effect `String.configCase` at the cache level, not
  in services. Already-canonical identifiers remain stable. Each name has its
  own L1 LRU; sub-namespaces share that limit. Different options for an
  existing name throw.
- Set finite `maxItems`: `1` for one list or success marker, a positive
  `*_CACHE_MAX_SIZE` environment setting for request-keyed scenarios. Counts
  limit entries, not bytes; Redis retention is controlled by TTL/server policy.
- Cache JSON-compatible data. Reconstruct `Map`s and Effect `Option`s outside
  the cache. Health factories return a success marker, never `undefined`.
  Preserve existing exception contracts with the shared `getOrSet` wrapper.
- Pass every input that affects the result in `getOrSet`'s `key`
  (`CacheKeyInput`); `getOrSet` hashes keys automatically via `cacheKey` (do
  not pre-wrap keys in `cacheKey(...)` at `getOrSet` call sites): `string` for
  a single identifier, `readonly string[]` for an ordered positional tuple, and
  `ReadonlySet<string>` for an unordered set of distinct identifiers (sorted
  before hashing). Include locale or configuration scope when it changes the
  cached value.
- Hashing identifiers does not anonymize payloads; do not log request-dependent
  keys, payloads, or raw errors. Cache diagnostics show only explicitly
  allowlisted static keys in development; all other keys are redacted.

## TTL, grace, and side effects

- Set TTL per scenario.
- Grace is opt-in according to freshness requirements; do not serve stale
  health or eligibility by default.
- Keep audit and other side effects outside factories so they run on hits.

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
