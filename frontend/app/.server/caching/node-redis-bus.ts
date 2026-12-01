import type { BusDriver, CreateBusDriverResult } from 'bentocache/types';
import * as z from 'zod';

import type { RedisClient } from '~/.server/data/redis/redis-client';
import type { Logger } from '~/.server/logging';

type Message = Parameters<BusDriver['publish']>[1];
const envelopeSchema = z.object({ busId: z.string(), payload: z.json() });
const initializationTimeoutMilliseconds = 5000;

/**
 * Node-redis transport for BentoCache invalidation. Pub/Sub uses a duplicate
 * connection; normal commands keep using the application's shared Redis client.
 */
export class NodeRedisBus implements BusDriver {
  private readonly subscriber: RedisClient;
  private readonly connection: RedisClient;
  private readonly log: Logger;
  private readonly onReady: () => void;
  private readonly subscriptions = new Map<string, { ready: Promise<void>; listener: (data: string | Buffer) => void }>();
  private id = '';
  private reconnect?: () => void | Promise<void>;
  private recovering?: Promise<void>;
  private recoveryTimer?: ReturnType<typeof setTimeout>;
  private initialized = false;
  private stopped = false;

  constructor(connection: RedisClient, log: Logger, onReady: () => void = () => {}) {
    this.connection = connection;
    this.subscriber = connection.duplicate();
    this.log = log;
    this.onReady = onReady;
    this.subscriber.on('error', () => {
      this.log.error('Cache invalidation connection failed');
      this.recoverSubscriptions();
    });
    this.subscriber.on('ready', () => {
      this.recoverSubscriptions();
    });
  }

  async connect(): Promise<void> {
    await this.withInitializationDeadline<RedisClient>(this.subscriber.connect());
  }

  private async withInitializationDeadline<T>(operation: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Cache invalidation initialization timed out')), initializationTimeoutMilliseconds);
    });

    try {
      return await Promise.race([operation, deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  private recoverSubscriptions(): void {
    if (!this.initialized || this.stopped || this.recovering || this.recoveryTimer) {
      return;
    }

    this.recovering = this.restoreSubscriptions()
      .catch(() => {
        if (!this.stopped) {
          this.log.warn('Cache invalidation reconnect failed');
          this.recoveryTimer = setTimeout(() => {
            this.recoveryTimer = undefined;
            this.recoverSubscriptions();
          }, 1000);
          this.recoveryTimer.unref();
        }
      })
      .finally(() => {
        this.recovering = undefined;
      });
  }

  private async restoreSubscriptions(): Promise<void> {
    // Sentinel does not forward its dedicated Pub/Sub socket's ready event.
    // Fresh subscription acknowledgements prove that missed messages are over.
    await Promise.all(
      [...this.subscriptions].map(async ([channel, { listener }]) => {
        await this.subscriber.unsubscribe(channel, listener);
        await this.subscriber.subscribe(channel, listener);
      }),
    );

    if (!this.stopped) {
      this.onReady();
      await this.reconnect?.();
    }
  }

  setId(id: string): this {
    this.id = id;
    return this;
  }

  onReconnect(callback: () => void | Promise<void>): void {
    this.reconnect = callback;
  }

  async publish(channel: string, message: Message): Promise<void> {
    await this.connection.publish(channel, JSON.stringify({ busId: this.id, payload: message }));
  }

  // BentoCache ignores this promise; ready() must await the exact same promise to handle failures.
  // oxlint-disable-next-line typescript/promise-function-async
  subscribe<T extends Message>(channel: string, handler: (message: T) => void | Promise<void>): Promise<void> {
    const listener = (data: string | Buffer) => {
      let decoded: unknown;

      try {
        decoded = JSON.parse(typeof data === 'string' ? data : data.toString());
      } catch (error) {
        if (!(error instanceof SyntaxError)) {
          throw error;
        }

        this.log.error('Invalid cache invalidation message');
        return;
      }

      const envelope = envelopeSchema.safeParse(decoded);

      if (!envelope.success) {
        this.log.error('Invalid cache invalidation message');
        return;
      }

      if (envelope.data.busId === this.id) {
        return;
      }

      Promise.resolve()
        .then((): void | Promise<void> => handler(envelope.data.payload as T))
        .catch(() => this.log.error('Cache invalidation handler failed'));
    };

    const subscription = this.subscriber.subscribe(channel, listener).then(() => {});
    this.subscriptions.set(channel, { ready: subscription, listener });
    return subscription;
  }

  async ready(): Promise<void> {
    await this.withInitializationDeadline(Promise.all([...this.subscriptions.values()].map(async ({ ready }) => await ready)));
    this.initialized = true;
  }

  async unsubscribe(channel: string): Promise<void> {
    await this.subscriber.unsubscribe(channel);
    this.subscriptions.delete(channel);
  }

  async disconnect(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.recoveryTimer);
    this.recoveryTimer = undefined;

    if (this.subscriber.isOpen) {
      await this.subscriber.destroy();
    }
  }
}

export function nodeRedisBus(transport: NodeRedisBus): CreateBusDriverResult {
  return {
    options: { retryQueue: { enabled: true, maxSize: 1000 } },
    factory: () => transport,
  };
}
