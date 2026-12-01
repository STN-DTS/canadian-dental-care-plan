import { Option } from 'effect';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createClient } from 'redis';
import { describe, expect, it } from 'vitest';

import { RedisStore } from '~/.server/data/store/store-redis';
import { deleteSingleton, setSingleton } from '~/.server/utils/instance-registry';

const url = process.env.SESSION_TEST_REDIS_URL;

describe.skipIf(!url)('RedisStore with real Redis', () => {
  it('shares immutable values across clients, slides expiry, touches, and clears scoped hashes', async () => {
    const writer = createClient({ url });
    const reader = createClient({ url });
    writer.on('error', () => {});
    reader.on('error', () => {});
    const namespace = `SESSION_TEST:${randomUUID()}`;
    const writerStore = new RedisStore<string>(namespace, { ttlSeconds: 1 });
    const readerStore = new RedisStore<string>(namespace, { ttlSeconds: 1 });
    const writerObjectStore = new RedisStore<{ nested: { ids: string[] } }>(namespace, { ttlSeconds: 5 });
    const readerObjectStore = new RedisStore<{ nested: { ids: string[] } }>(namespace, { ttlSeconds: 5 });

    const useClient = (client: typeof writer): void => {
      deleteSingleton('redisClient');
      setSingleton('redisClient', client);
    };

    try {
      await Promise.all([writer.connect(), reader.connect()]);

      useClient(writer);
      await writerStore.set({ key: 'shared', value: 'from-writer' });
      await writerStore.set({ key: 'short', value: 'a' });
      await writerStore.set({ key: 'long', value: 'b', ttlSeconds: 5 });
      await writerObjectStore.set({ key: 'object', value: { nested: { ids: ['one'] } } });
      expect((await writer.hpTTL(namespace, ['long']))?.[0]).toBeGreaterThan(1_000);

      useClient(reader);
      await expect(readerStore.find('shared')).resolves.toEqual(Option.some('from-writer'));
      const snapshot = Option.getOrThrow(await readerObjectStore.find('object'));
      expect(Object.isFrozen(snapshot.nested.ids)).toBe(true);
      expect(Reflect.set(snapshot.nested.ids, '0', 'changed')).toBe(false);
      await expect(readerStore.touch({ key: 'short', ttlSeconds: 3 })).resolves.toBe(true);
      await expect(readerStore.touch({ key: 'missing', ttlSeconds: 3 })).resolves.toBe(false);
      await readerStore.delete('shared');
      await expect(readerStore.find('shared')).resolves.toEqual(Option.none());

      useClient(writer);
      await writerStore.set({ key: 'sliding', value: 'unchanged' });
      const originalBytes = await reader.hGet(namespace, 'sliding');

      await delay(700);
      await expect(writerStore.find('sliding', { extendTtl: 2 })).resolves.toEqual(Option.some('unchanged'));
      expect(await reader.hGet(namespace, 'sliding')).toBe(originalBytes);

      await delay(500);
      await expect(writerStore.find('sliding')).resolves.toEqual(Option.some('unchanged'));
      await expect(writerStore.find('short')).resolves.toEqual(Option.some('a'));
      await expect(readerStore.touchAll({ ttlSeconds: 4 })).resolves.toBe(4);

      const scoped = writerStore.scope('child');
      await scoped.set({ key: 'k', value: 'scoped-val' });
      await expect(readerStore.scope('child').find('k')).resolves.toEqual(Option.some('scoped-val'));
      await writerStore.clear();
      expect(await writer.exists(namespace)).toBe(0);
      await expect(readerStore.scope('child').find('k')).resolves.toEqual(Option.some('scoped-val'));
      await scoped.clear();
      expect(await writer.exists(`${namespace}:child`)).toBe(0);
    } finally {
      deleteSingleton('redisClient');

      if (writer.isOpen) {
        const leftovers = [namespace, ...(await writer.keys(`${namespace}:*`))];
        await writer.unlink(leftovers);
      }

      await Promise.all([writer.isOpen ? writer.close() : Promise.resolve(), reader.isOpen ? reader.close() : Promise.resolve()]);
    }
  }, 15_000);
});
