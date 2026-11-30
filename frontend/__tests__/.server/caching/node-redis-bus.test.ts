import type { RedisClientType } from 'redis';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { createCacheProvider } from '~/.server/caching/global-cache';
import { NodeRedisBus } from '~/.server/caching/node-redis-bus';
import type { Logger } from '~/.server/logging';

function createConnection() {
  const connection = mock<RedisClientType>();
  const subscriber = mock<ReturnType<RedisClientType['duplicate']>>();
  Object.defineProperty(subscriber, 'isOpen', { value: true });
  connection.duplicate.mockReturnValue(subscriber);
  subscriber.connect.mockResolvedValue(subscriber);
  subscriber.subscribe.mockResolvedValue(undefined);
  subscriber.unsubscribe.mockResolvedValue(undefined);
  return { connection, subscriber, log: mock<Logger>() };
}

afterEach(() => vi.useRealTimers());

describe('NodeRedisBus lifecycle', () => {
  it('bounds first-use connection initialization and destroys the owned subscriber', async () => {
    vi.useFakeTimers();
    const { connection, subscriber, log } = createConnection();
    subscriber.connect.mockReturnValue(new Promise(() => {}));
    const initialization = createCacheProvider('TIMEOUT_TEST', 1, 'test', log, connection).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(5000);
    expect(await initialization).toEqual(new Error('Cache invalidation initialization timed out'));
    expect(subscriber.destroy).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cleans BentoCache retry timers when initial subscription fails', async () => {
    vi.useFakeTimers();
    const { connection, subscriber, log } = createConnection();
    const failure = new Error('subscription rejected');
    subscriber.subscribe.mockRejectedValue(failure);
    await expect(createCacheProvider('SUBSCRIPTION_TEST', 1, 'test', log, connection)).rejects.toBe(failure);
    expect(subscriber.destroy).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('clears L1 again after fresh subscription acknowledgements without a ready event', async () => {
    const { connection, subscriber, log } = createConnection();
    const clear = vi.fn();
    const bus = new NodeRedisBus(connection, log, clear);
    await bus.connect();
    await bus.subscribe('channel', () => {});
    await bus.ready();
    let resume: (() => void) | undefined;
    const resumed = new Promise<void>((resolve) => {
      resume = resolve;
    });
    subscriber.subscribe.mockReturnValueOnce(resumed);
    const onError = subscriber.on.mock.calls.find(([event]) => event === 'error')?.[1];

    if (!onError) {
      throw new Error('Subscriber error handler was not registered.');
    }

    onError(new Error('connection interrupted'));
    expect(clear).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(subscriber.subscribe).toHaveBeenCalledTimes(2));
    expect(clear).not.toHaveBeenCalled();

    if (!resume) {
      throw new Error('Subscription acknowledgement was not initialized.');
    }

    resume();
    await vi.waitFor(() => expect(clear).toHaveBeenCalledOnce());
    expect(subscriber.unsubscribe).toHaveBeenCalledWith('channel', subscriber.subscribe.mock.calls[0]?.[1]);
    await bus.disconnect();
  });

  it('retries transient subscription failures and cancels pending retries on shutdown', async () => {
    vi.useFakeTimers();
    const { connection, subscriber, log } = createConnection();
    const bus = new NodeRedisBus(connection, log);
    await bus.connect();
    await bus.subscribe('channel', () => {});
    await bus.ready();
    subscriber.subscribe.mockRejectedValueOnce(new Error('temporary subscription failure'));
    const onError = subscriber.on.mock.calls.find(([event]) => event === 'error')?.[1];

    if (!onError) {
      throw new Error('Subscriber error handler was not registered.');
    }

    onError(new Error('connection interrupted'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(subscriber.subscribe).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);

    subscriber.subscribe.mockRejectedValue(new Error('subscription unavailable'));
    onError(new Error('connection interrupted'));
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);
    await bus.disconnect();
    expect(vi.getTimerCount()).toBe(0);
  });
});
