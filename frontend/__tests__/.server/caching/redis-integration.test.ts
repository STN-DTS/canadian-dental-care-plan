import type { CacheProvider } from 'bentocache/types';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createClient } from 'redis';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { createCacheProvider } from '~/.server/caching/global-cache';
import type { Logger } from '~/.server/logging';

type Response = { kind: 'ready' | 'response' | 'log'; id?: number; result?: unknown; error?: string; message?: string };
type Command = { op: string; key?: string; value?: string; ttl?: number };

function startPod(prefix: string, useSentinel: boolean, buildVersion = '1.0.0') {
  const child = fork(fileURLToPath(new URL('./fixtures/cache-worker.ts', import.meta.url)), {
    cwd: fileURLToPath(new URL('../../..', import.meta.url)),
    execArgv: ['--import', 'tsx'],
    env: { ...process.env, CACHE_TEST_PREFIX: prefix, CACHE_TEST_USE_SENTINEL: String(useSentinel), CACHE_TEST_BUILD_VERSION: buildVersion },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  const pending = new Map<number, { resolve: (result: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  const logs: string[] = [];
  let id = 0;
  let stderr = '';
  child.stderr?.on('data', (data: Buffer) => {
    stderr += data.toString();
  });
  let readyResolve: () => void;
  let readyReject: (error: Error) => void;
  const ready = new Promise<void>((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });
  const readyTimer = setTimeout(() => readyReject(new Error(`Cache worker startup timed out: ${stderr}`)), 5000);
  child.on('message', (message: Response) => {
    if (message.kind === 'ready') {
      clearTimeout(readyTimer);
      readyResolve();
    } else if (message.kind === 'log' && message.message) {
      logs.push(message.message);
    } else if (message.id !== undefined) {
      const request = pending.get(message.id);
      pending.delete(message.id);
      clearTimeout(request?.timer);

      if (message.error) {
        request?.reject(new Error(message.error));
      } else {
        request?.resolve(message.result);
      }
    }
  });
  child.on('error', (error) => {
    clearTimeout(readyTimer);
    readyReject(error);
  });
  child.on('exit', (code) => {
    clearTimeout(readyTimer);
    const error = new Error(`Cache worker exited (${code}): ${stderr}`);
    readyReject(error);

    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(error);
    }

    pending.clear();
  });

  return {
    child,
    ready,
    logs,
    async request(command: Command): Promise<unknown> {
      return await new Promise((resolve, reject) => {
        const requestId = ++id;
        const timer = setTimeout(() => {
          pending.delete(requestId);
          reject(new Error(`Cache worker ${command.op} timed out: ${stderr}`));
        }, 5000);
        pending.set(requestId, { resolve, reject, timer });
        child.send({ ...command, id: requestId }, (error) => {
          if (error) {
            clearTimeout(timer);
            pending.delete(requestId);
            reject(error);
          }
        });
      });
    },
  };
}

async function stopPod(pod: ReturnType<typeof startPod>): Promise<void> {
  try {
    if (pod.child.connected) {
      await pod.request({ op: 'shutdown' });
    }
  } finally {
    if (pod.child.exitCode === null && pod.child.signalCode === null) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          pod.child.kill('SIGKILL');
          reject(new Error('Cache worker shutdown timed out'));
        }, 2000);
        pod.child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }
}

describe.skipIf(!process.env.CACHE_TEST_REDIS_URL)('BentoCache with real Redis and independent pod processes', () => {
  it('invalidates peer L1 even if received-event logging fails', async () => {
    const connection = createClient({ url: process.env.CACHE_TEST_REDIS_URL });
    const logger = mock<Logger>();
    logger.trace.mockImplementation((message) => {
      if (message === 'BentoCache two-layer: received entry-write notification') {
        throw new Error('private-received-event-error');
      }
    });
    logger.error.mockImplementation(() => {
      throw new Error('private-fallback-error');
    });
    const warning = vi.spyOn(process, 'emitWarning').mockImplementation(() => {});
    let writer: CacheProvider | undefined;
    let reader: CacheProvider | undefined;

    try {
      await connection.connect();
      const name = `EVENT_FAILURE_${randomUUID().replaceAll('-', '').toUpperCase()}`;
      const prefix = `EVENT_FAILURE:${randomUUID()}`;
      const source = await createCacheProvider(name, 1, prefix, mock<Logger>(), connection);
      writer = source;
      const peer = await createCacheProvider(name, 1, prefix, logger, connection);
      reader = peer;

      await source.set({ key: 'key', value: 'first' });
      expect(await peer.get({ key: 'key' })).toBe('first');
      await source.set({ key: 'key', value: 'updated' });
      await expect.poll(async () => await peer.get({ key: 'key' })).toBe('updated');
      expect(warning).toHaveBeenCalledWith('BentoCache diagnostic logging failed');
      expect(JSON.stringify(warning.mock.calls)).not.toContain('private-');
      await source.expire({ key: 'key' });
      await expect.poll(() => logger.trace.mock.calls.some(([message]) => message === 'BentoCache two-layer: received entry-expire notification')).toBe(true);
    } finally {
      await Promise.all([writer?.disconnect(), reader?.disconnect()]);

      if (connection.isOpen) {
        await connection.close();
      }

      warning.mockRestore();
    }
  }, 15_000);

  it.each(process.env.CACHE_TEST_REDIS_SENTINEL_PORT ? [false, true] : [false])(
    'shares L2, invalidates peer L1, survives reconnects and keeps diagnostics private (Sentinel: %s)',
    async (useSentinel) => {
      const prefix = `CACHE_TEST:${randomUUID()}`;
      const a = startPod(prefix, useSentinel);
      const b = startPod(prefix, useSentinel);
      const nextVersion = startPod(prefix, useSentinel, '2.0.0');
      const admin = createClient({ url: process.env.CACHE_TEST_REDIS_URL });
      admin.on('error', (error) => {
        throw error;
      });

      try {
        await Promise.all([a.ready, b.ready, nextVersion.ready, admin.connect()]);
        expect(await a.request({ op: 'getOrSet', key: 'shared', value: 'first' })).toBe('first');
        expect(await b.request({ op: 'getOrSet', key: 'shared', value: 'unexpected' })).toBe('first');
        expect(await a.request({ op: 'calls' })).toBe(1);
        expect(await b.request({ op: 'calls' })).toBe(0);
        await expect.poll(() => a.logs.some((message) => message.includes('BentoCache two-layer: published entry-write notification'))).toBe(true);
        await expect.poll(() => b.logs.some((message) => message.includes('BentoCache two-layer: received entry-write notification'))).toBe(true);
        expect(await nextVersion.request({ op: 'getOrSet', key: 'shared', value: 'new-version' })).toBe('new-version');
        expect(await nextVersion.request({ op: 'calls' })).toBe(1);

        await a.request({ op: 'set', key: 'shared', value: 'updated' });
        await expect.poll(async () => await b.request({ op: 'get', key: 'shared' })).toBe('updated');
        await a.request({ op: 'delete', key: 'shared' });
        await expect.poll(async () => await b.request({ op: 'get', key: 'shared' })).toBeUndefined();
        await expect.poll(() => b.logs.some((message) => message.includes('BentoCache two-layer: received entry-delete notification'))).toBe(true);

        await a.request({ op: 'set', key: 'reconnect', value: 'before' });
        expect(await b.request({ op: 'get', key: 'reconnect' })).toBe('before');
        await a.request({ op: 'set', key: 'reconnect-template', value: 'after' });
        const keys = await admin.keys(`*${encodeURIComponent(prefix)}*`);
        const reconnectKey = keys.find((key) => key.endsWith(':RECONNECT'));
        const templateKey = keys.find((key) => key.endsWith(':RECONNECT_TEMPLATE'));
        const template = templateKey ? await admin.get(templateKey) : undefined;

        if (!reconnectKey || !template) {
          throw new Error('Reconnect fixtures were not persisted in Redis.');
        }

        // The transaction prevents a resubscription between disconnect and update.
        await admin.multi().addCommand(['CLIENT', 'KILL', 'TYPE', 'pubsub']).set(reconnectKey, template, { PX: 60_000 }).exec();
        await expect.poll(async () => await b.request({ op: 'get', key: 'reconnect' }), { timeout: 5000 }).toBe('after');

        await a.request({ op: 'set', key: 'expires', value: 'short', ttl: 100 });
        await expect.poll(async () => await b.request({ op: 'get', key: 'expires' })).toBeUndefined();
        const results = await Promise.all(Array.from({ length: 5 }, async () => await a.request({ op: 'getOrSet', key: 'concurrent', value: 'deduplicated' })));
        expect(results).toEqual(Array.from({ length: 5 }, () => 'deduplicated'));
        expect(await a.request({ op: 'calls' })).toBe(2);

        await a.request({ op: 'disconnectPublisher' });
        expect(await a.request({ op: 'getOrSet', key: 'offline', value: 'fallback' })).toBe('fallback');
        expect(a.logs.some((message) => message.includes('failed on remote cache'))).toBe(true);
        await a.request({ op: 'reconnectPublisher' });
        await a.request({ op: 'set', key: 'recovered', value: 'online' });
        expect(await b.request({ op: 'get', key: 'recovered' })).toBe('online');

        const canary = '123456789-person@example.test-token-canary';
        await a.request({ op: 'set', key: canary, value: canary });
        expect(await b.request({ op: 'get', key: canary })).toBe(canary);
        const output = [...a.logs, ...b.logs].join('\n');
        expect(output).not.toContain(canary);
        expect(output).not.toMatch(/123456789|person@example\.test|TOKEN_CANARY/);
        await a.request({ op: 'clear' });
        await expect.poll(async () => await b.request({ op: 'get', key: canary })).toBeUndefined();
        await expect.poll(() => b.logs.some((message) => message.includes('BentoCache two-layer: received cache-clear notification'))).toBe(true);
      } finally {
        try {
          await Promise.all([stopPod(a), stopPod(b), stopPod(nextVersion)]);
        } finally {
          if (admin.isOpen) {
            await admin.close();
          }
        }
      }
    },
    30_000,
  );
});
