# Session-scoped storage

Multi-step flow state and per-session Power Platform caches are stored outside the Express session, in session-scoped storage backed by Redis (production) or memory (local development and tests).

The Express session itself holds only authentication values (`idToken`, `userInfoToken`) and, after same-user re-authentication, `originalId`. Per-state OIDC handshake transactions are stored separately in `AuthHandshakeStore`.

## Why

Express saves `req.session` as one object. Two concurrent requests can each load the session, and the slower one overwrites the newer state with a stale copy. In production this caused unexpected "application state not found" redirects.

Storing each piece of state under its own key removes those whole-session overwrites. The Express session is then written only at login or when the session cookie is first issued.

This does not change the security boundary: state still belongs to a browser session, not to an independently verified person.

## Using it

Routes and route helpers read and write session data through [`getSessionStorages`](../../app/.server/context/session-storages-context.ts), which returns feature storages bound to the current request's Express session:

```ts
const state = await getSessionStorages().profileEmailAddressFlow.find();
await getSessionStorages().status.set(new StatusStorageKey({ flowId: id }), newState);
await getSessionStorages().clientApplication.delete(new ClientApplicationStorageKey({ applicationYearId }));
```

The accessor caches the bound views in the request's React Router context. Without an explicit context, it requires the request scope established by `contextStorageMiddleware`. Application, document-upload, and status flow-state helpers resolve their session from this scope rather than accepting a separate session argument. Code that works directly with a session outside a request can use `getSessionStorage(session)` instead.

[`SessionStorageRegistry`](../../app/.server/routes/data/session-storage-registry.ts) is bound as a singleton in the DI container with [`SessionStorageConfig`](../../app/.server/routes/data/session-storage-config.ts). It owns one namespace-specific view per feature, built with [`SessionStorageImpl`](../../app/.server/data/session-storage-impl.ts); the views share a backing store. Keyed namespaces accept typed `Data.TaggedClass` keys from [`session-storage-keys.ts`](../../app/.server/routes/data/session-storage-keys.ts), each implementing `toStorageKey()` (hashing raw client identifiers via `cacheKey` while preserving opaque flow IDs verbatim). [`routes/data/session-storage.ts`](../../app/.server/routes/data/session-storage.ts) exports the entry points `getSessionStorage`, `touchSessionStorage` and `deleteSessionStorage`. `forSession(session)` binds the namespace views to the session. The bound stores:

- expose `find()`, `set(value)` and `delete()` for single-entry namespaces, or `find(key)`, `set(key, state)`, `delete(key)` and `clear()` for typed keyed namespaces;
- call `session.initialize()` in `set()` so Express persists the session and sends a cookie.

In route tests, mock the context accessor and return mocked feature storages:

```ts
vi.mock(import('~/.server/context/session-storages-context'));

const statusStorage = mock<SessionStorages['status']>();
vi.mocked(getSessionStorages).mockReturnValue(mock<SessionStorages>({ status: statusStorage }));
```

To add a namespace:

1. Add the namespace and its storage type to `SessionStorageByNamespace`, and its config to `createSessionStorageConfigs()`.
2. If the namespace is keyed at runtime, add a `Data.TaggedClass` key implementing `SessionStorageKey` in [`session-storage-keys.ts`](../../app/.server/routes/data/session-storage-keys.ts).
3. Construct its `SessionStorageImpl` in the registry's namespace map; session-wide operations include it automatically.
4. Add a getter to `forSession()` using the appropriate session-bound adapter and update `SessionStorages`.

Choose the namespace options as follows:

- **Namespace**: use a static uppercase name such as `STATUS`. It must not contain `:`. Define each namespace once in `SessionStorageRegistry` so its options remain consistent.
- **`storageType: 'sliding'` (multi-step workflow state)**: use it for non-reconstructible in-progress user flows. Entries use the session store's TTL and each successful `find()` or `touchSession()` extends the entry's TTL, so users are not timed out while reading pages or retrying failed form submissions.
- **`storageType: 'fixed'` (session-scoped read-through cache)**: use it for reconstructible snapshots of upstream Power Platform / Interop data. Requires an explicit absolute `ttlSeconds` (defaulting to `SESSION_STORAGE_CACHE_TTL_SECONDS`, with optional per-namespace overrides) and is never extended on reads or session keepalive.
- **`fixedKey: SINGLE_ENTRY_KEY`**: use it when the namespace holds one entry per session. `set()` then rejects other keys, and `touchSession()` refreshes that field without listing the hash first. Leave it unset for namespaces keyed at runtime, such as flow ids.
- **Values**: values must be JSON-compatible. `find()` returns a deeply readonly, frozen copy. Create a new object rather than mutating it. Properties set to `undefined` are dropped when the value is saved.

See [`SessionStorageConfig`](../../app/.server/routes/data/session-storage-config.ts) for the active namespaces, TTL overrides, and sliding/fixed settings.

## How it works

### Keys

```text
SESSION:<sid>                              Express session (connect-redis string)
SESSION:<sid>:STATE:<NAMESPACE>            Redis hash: one field per state entry
  <key> -> JSON value                      each field has its own TTL
```

Each namespace keeps all of a session's entries in one hash, much like the former grouping of flow state inside the Express session, but each entry is written as its own field. Writing one flow never rewrites the other fields.

Single-entry namespaces (configured with `fixedKey: SINGLE_ENTRY_KEY`) hold one field, `current`; other namespaces are keyed at runtime by flow id or `applicationYearId`.

The `SESSION` prefix comes from `SESSION_KEY_PREFIX`. It stays the same across releases and never includes `BUILD_VERSION`.

### Session-wide touch and delete

Each namespace store can touch or delete all of its own entries for a session. The registry calls every store, so there is no per-session index and Redis is never scanned:

- `touchSessionStorage(storageId)` calls `touchSession()` on every store for the given storage ID (`getSessionStorageId(session)`). Only sliding namespaces extend their entries; fixed-TTL caches keep their expiry and are fetched again on a miss. `POST /api/session` (`action: 'extend'`) and `ExpressSession.regenerate({ preserveOriginalId: true })` call it to keep sliding state aligned with the refreshed Express session.
- `deleteSessionStorage(storageId)` calls `deleteSession()` on every store for the given storage ID (`getSessionStorageId(session)`). `ExpressSession.destroy()` and default `regenerate()` call it after capturing the storage ID before Express mutates `req.session`.

The hash is the namespace's own list of keys:

- `set()` writes one field with `HSETEX ... PX`, setting only that field's TTL.
- A sliding `find()` reads and extends one field atomically with `HGETEX ... PX`.
- `delete()` removes one field with `HDEL`.
- `touchSession()` lists the live fields with `HKEYS` and refreshes them with one `HPEXPIRE`. A fixed-key store skips `HKEYS`.
- `deleteSession()` removes the whole hash with one `UNLINK`.

Expired fields are invisible and removed by Redis; a hash disappears when its last field expires or is deleted. Each operation is a single command, except `touchSession()` on a runtime-keyed namespace, which takes two. Per-field TTLs require **Redis 8.0 or later** (`HPEXPIRE` since 7.4; `HSETEX` and `HGETEX` since 8.0).

### Expiry

Both Express Redis sessions and session-scoped storage compute their base TTL through [`calculateSessionTtlSeconds`](../../app/.server/data/session-storage.ts):

- **Express Redis session:** `Math.ceil(SESSION_EXPIRES_SECONDS * 1.05)` — a 5% clock-drift allowance rounded up to whole seconds (21 minutes / 1260s by default; 16s for a 15-second session rather than the invalid Redis TTL `15.75`). If the cookie has an expiry, `connect-redis` instead uses its remaining lifetime, also rounded up to whole seconds.
- **Session-scoped storage:** `Math.ceil(SESSION_EXPIRES_SECONDS * 1.05) + SESSION_STORAGE_TTL_OFFSET_SECONDS` — 22 minutes (1320s) with the default settings, ensuring session storage never expires before the Express session even when the offset is `0`. The 1-minute offset lets a submission that starts near the end of the session finish and reach the confirmation page. Expiry relies only on the backend's TTL; `lastUpdatedOn` in application state is kept only for debugging. Session-state stores keep millisecond precision, rounding up only after converting seconds to milliseconds.

### Express session lifecycle ([`session.ts`](../../app/.server/web/session.ts))

`express-session` runs with `saveUninitialized: false`, `resave: false`, and `rolling: true`. The first `session.initialize()` call sets `__initializedAt`, which makes Express save the session and send `Set-Cookie`. Later calls do nothing, so the session object is not rewritten; `rolling: true` keeps refreshing its TTL.

### Backends ([`data/store/`](../../app/.server/data/store/))

[`createStore`](../../app/.server/data/store/store-factory.ts) returns a shared [`Store`](../../app/.server/data/store/store.ts) instance for each name. Missing keys return `Option.none()`, and a stored `null` returns `Option.some(null)`. Both backends store JSON text with a native per-entry TTL. `scope(name)` returns a lightweight child store under `<namespace>:<name>` — a separate Redis hash on `RedisStore`, or an isolated scope sharing the parent's bounded LRU on `MemoryStore`.

| Operation      | [`RedisStore`](../../app/.server/data/store/store-redis.ts) | [`MemoryStore`](../../app/.server/data/store/store-memory.ts) |
| -------------- | ----------------------------------------------------------- | ------------------------------------------------------------- |
| Read           | `HGET`                                                      | Map lookup                                                    |
| Sliding read   | `HGETEX ... PX` (atomic)                                    | Updates the expiry in place                                   |
| Write          | `HSETEX ... PX` (or `HSET` without a TTL)                   | Map write                                                     |
| Touch          | `HPEXPIRE` (or `HEXISTS` without a TTL)                     | Updates the expiry in place                                   |
| Touch all      | `HKEYS`, then `HPEXPIRE`                                    | Updates all live entries in the scope                         |
| Delete         | `HDEL`                                                      | Map delete                                                    |
| Clear          | `UNLINK` (the store's hash key)                             | Removes all entries in the scope                              |
| Capacity limit | Set by the Redis server                                     | LRU with `SESSION_STORAGE_MEMORY_MAX_SIZE` entries            |

Redis failures reject; they never look like a missing key. Failed initialization is retried on the next operation. `RedisStore` uses the shared Redis client and never closes it. TTLs are rounded up to whole milliseconds because Redis rejects fractional values.

`MemoryStore` is process-local and is not suitable for production deployments with several pods. Scoped child stores share the parent's `SESSION_STORAGE_MEMORY_MAX_SIZE` entry limit.

> **Never use `FLUSHDB`/`FLUSHALL` on the shared Redis instance.** The `SESSION` prefix is shared with `connect-redis`, so flushing the database would also delete Express sessions. Calling `clear()` on a scoped session store only unlinks its own `SESSION:<sid>:STATE:<NAMESPACE>` hash.

## Configuration

| Variable                                                | Default                                               | Purpose                                               |
| ------------------------------------------------------- | ----------------------------------------------------- | ----------------------------------------------------- |
| `SESSION_STORAGE_TYPE`                                  | `memory`                                              | Backend: `memory` or `redis`                          |
| `SESSION_KEY_PREFIX`                                    | `SESSION:`                                            | Base key prefix, shared with `connect-redis`          |
| `SESSION_EXPIRES_SECONDS`                               | `1200`                                                | Express session lifetime                              |
| `SESSION_STORAGE_TTL_OFFSET_SECONDS`                    | `60`                                                  | Added to the session lifetime for the default TTL     |
| `SESSION_STORAGE_MEMORY_MAX_SIZE`                       | `1000`                                                | Memory backend entry limit                            |
| `SESSION_STORAGE_CACHE_TTL_SECONDS`                     | `300`                                                 | Default TTL for all fixed-TTL Power Platform caches   |
| `SESSION_STORAGE_APPEAL_UPLOAD_ELIGIBILITY_TTL_SECONDS` | _(falls back to `SESSION_STORAGE_CACHE_TTL_SECONDS`)_ | Optional TTL override for `APPEAL_UPLOAD_ELIGIBILITY` |
| `SESSION_STORAGE_APPLICANT_TTL_SECONDS`                 | _(falls back to `SESSION_STORAGE_CACHE_TTL_SECONDS`)_ | Optional TTL override for `APPLICANT`                 |
| `SESSION_STORAGE_CLIENT_APPLICATION_TTL_SECONDS`        | _(falls back to `SESSION_STORAGE_CACHE_TTL_SECONDS`)_ | Optional TTL override for `CLIENT_APPLICATION`        |
| `SESSION_STORAGE_CLIENT_ELIGIBILITY_TTL_SECONDS`        | _(falls back to `SESSION_STORAGE_CACHE_TTL_SECONDS`)_ | Optional TTL override for `CLIENT_ELIGIBILITY`        |
| `SESSION_STORAGE_EVIDENTIARY_DOCUMENTS_TTL_SECONDS`     | _(falls back to `SESSION_STORAGE_CACHE_TTL_SECONDS`)_ | Optional TTL override for `EVIDENTIARY_DOCUMENTS`     |
| `SESSION_STORAGE_LETTERS_TTL_SECONDS`                   | _(falls back to `SESSION_STORAGE_CACHE_TTL_SECONDS`)_ | Optional TTL override for `LETTERS`                   |
| `SESSION_STORAGE_PROGRAM_APPLICANT_TTL_SECONDS`         | _(falls back to `SESSION_STORAGE_CACHE_TTL_SECONDS`)_ | Optional TTL override for `PROGRAM_APPLICANT`         |

Settings are read on the first storage operation, not when a module is imported.

## Known limitations

- **Last write wins per key.** Each field write is atomic, and concurrent writes to different keys do not affect each other. Two concurrent read-modify-write updates of the same flow key are not merged, versioned, or checked with compare-and-swap.
- **Missing application state is measured.** The `cdcp.application.state.unavailable` counter ([`application-state-metrics.ts`](../../app/.server/observability/application-state-metrics.ts)) records the route, channel, and outcome.

Rejected alternatives: a separate key list per namespace (it could miss keys on concurrent first writes and needed extra commands), a key-level TTL on each hash (writing one entry would extend every entry in the namespace), a `cacheable` in-process layer that could return stale data across pods, BentoCache (its tiering and grace features do not apply to per-session state), and scanning key prefixes during logout.

## Testing

```sh
pnpm --filter @cdcp-rcsd/frontend run build
pnpm --filter @cdcp-rcsd/frontend run test:e2e
pnpm --filter @cdcp-rcsd/frontend exec playwright test --project=session-storage
```

The `session-storage` project uses the memory backend and mock services, with a 15-second storage TTL. It checks the status flow in English and French, and confirms that an extended application outlasts the original TTL while an unextended application expires. It does not test Redis expiry or failover. Add page interactions to the page objects in `frontend/e2e/pages/` rather than duplicating locators in specs.

The optional Redis integration test uses two independent clients and a unique key prefix. Run it only against a Redis instance used for this task and bound to loopback:

```sh
SESSION_TEST_REDIS_URL=redis://127.0.0.1:6379 pnpm test frontend/__tests__/.server/data/store/store-redis.integration.test.ts
```

## Cutover and rollback

This change renames namespaces from lowercase to uppercase (for example, `status` becomes `STATUS`), so existing records do not carry over. Before deploying or rolling back:

1. Get release-owner approval for a targeted reset of the old per-session indexes (`SESSION:<sid>:STATE`), state entries, and the related Express sessions. State is now stored in hashes at `SESSION:<sid>:STATE:<NAMESPACE>`; an old string at that name would make writes fail with `WRONGTYPE`. Confirm that Redis is 8.0 or later.
2. Stop traffic and the old application processes, then apply the reset.
3. Deploy, then verify login, new flow state, session extension, and cleanup before reopening traffic.

Downtime alone does not remove the old records. Keep `SESSION_KEY_PREFIX` unchanged.
