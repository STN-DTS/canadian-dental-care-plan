import type { JsonValue, Store, StoreOptions } from '~/.server/data/store/store';
import { MemoryStore } from '~/.server/data/store/store-memory';
import { RedisStore } from '~/.server/data/store/store-redis';
import { singleton } from '~/.server/utils/instance-registry';

export type StoreRegistry = Map<string, { options: StoreOptions; store: Store<JsonValue> }>;

function optionsMatch(existing: StoreOptions, incoming: StoreOptions): boolean {
  if (existing.backend !== incoming.backend || existing.ttlSeconds !== incoming.ttlSeconds) {
    return false;
  }

  return existing.backend === 'redis' && incoming.backend === 'redis' ? existing.client === incoming.client : existing.backend === 'memory' && incoming.backend === 'memory' && existing.maxSize === incoming.maxSize;
}

/**
 * Returns the store named `name` (also its key namespace). The same name always returns the same store;
 * requesting it again with different options throws.
 */
export function createStore<T extends JsonValue>(name: string, options: StoreOptions): Store<T> {
  const stores = singleton('stores', () => new Map());
  const existing = stores.get(name);

  if (existing) {
    if (!optionsMatch(existing.options, options)) {
      throw new Error(`Store "${name}" was already created with different options.`);
    }

    return existing.store as Store<T>;
  }

  const store = options.backend === 'redis' ? new RedisStore<T>(name, { ttlSeconds: options.ttlSeconds, client: options.client }) : new MemoryStore<T>({ ttlSeconds: options.ttlSeconds, maxSize: options.maxSize });
  stores.set(name, { options, store: store as Store<JsonValue> });
  return store;
}
