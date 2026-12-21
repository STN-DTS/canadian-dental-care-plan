// @vitest-environment node

import { Result } from 'effect';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_AUTH_HANDSHAKE_TTL_SECONDS } from '~/.server/auth/auth-handshake-config-schema';
import { AuthHandshakeBindingMismatchError, AuthHandshakeNotFoundError } from '~/.server/auth/auth-handshake-store';
import { MemoryAuthHandshakeStore } from '~/.server/auth/auth-handshake-store-memory';

describe('MemoryAuthHandshakeStore', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('stores and consumes concurrent tab handshakes independently', async () => {
    const store = new MemoryAuthHandshakeStore();

    const tab1 = await store.create({
      state: 'state-tab-1',
      codeVerifier: 'verifier-1',
      nonce: 'nonce-1',
      returnUrl: '/en/protected/home',
    });
    const tab2 = await store.create({
      state: 'state-tab-2',
      codeVerifier: 'verifier-2',
      nonce: 'nonce-2',
      returnUrl: '/en/protected/letters',
    });

    expect(tab1.bindingToken).not.toBe(tab2.bindingToken);

    const consumed2 = await store.consume('state-tab-2', tab2.bindingToken);
    const consumed1 = await store.consume('state-tab-1', tab1.bindingToken);

    expect(consumed2).toEqual(Result.succeed({ codeVerifier: 'verifier-2', nonce: 'nonce-2', returnUrl: '/en/protected/letters' }));
    expect(consumed1).toEqual(Result.succeed({ codeVerifier: 'verifier-1', nonce: 'nonce-1', returnUrl: '/en/protected/home' }));
  });

  it('rejects replay of an already-consumed state', async () => {
    const store = new MemoryAuthHandshakeStore();
    const { bindingToken } = await store.create({
      state: 'state-once',
      codeVerifier: 'verifier-once',
      nonce: 'nonce-once',
      returnUrl: '/en/protected/home',
    });

    expect(Result.isSuccess(await store.consume('state-once', bindingToken))).toBe(true);
    expect(await store.consume('state-once', bindingToken)).toEqual(Result.fail(new AuthHandshakeNotFoundError()));
  });

  it('returns binding_mismatch without deleting the victim handshake on wrong or missing binding token', async () => {
    const store = new MemoryAuthHandshakeStore();
    const { bindingToken } = await store.create({
      state: 'victim-state',
      codeVerifier: 'victim-verifier',
      nonce: 'victim-nonce',
      returnUrl: '/en/protected/profile',
    });

    expect(await store.consume('victim-state', '')).toEqual(Result.fail(new AuthHandshakeBindingMismatchError()));
    expect(await store.consume('victim-state', 'wrong-binding-token')).toEqual(Result.fail(new AuthHandshakeBindingMismatchError()));

    // Victim's handshake must still be intact and consumable with the legitimate token.
    expect(await store.consume('victim-state', bindingToken)).toEqual(Result.succeed({ codeVerifier: 'victim-verifier', nonce: 'victim-nonce', returnUrl: '/en/protected/profile' }));
  });

  it('expires entries after the 900-second TTL using Temporal clock', async () => {
    vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z') });
    const store = new MemoryAuthHandshakeStore();
    const { bindingToken } = await store.create({
      state: 'expiring-state',
      codeVerifier: 'verifier',
      nonce: 'nonce',
      returnUrl: '/',
    });

    vi.advanceTimersByTime((DEFAULT_AUTH_HANDSHAKE_TTL_SECONDS - 1) * 1000);
    // Still live at 899s — check with wrong token (does not consume).
    expect(await store.consume('expiring-state', 'wrong')).toEqual(Result.fail(new AuthHandshakeBindingMismatchError()));

    vi.advanceTimersByTime(1000);
    // Expired at exactly 900s.
    expect(await store.consume('expiring-state', bindingToken)).toEqual(Result.fail(new AuthHandshakeNotFoundError()));
  });

  it('evicts expired entries before live entries and bounds memory size', async () => {
    vi.useFakeTimers({ now: Temporal.Instant.from('2026-07-01T00:00:00Z') });
    const store = new MemoryAuthHandshakeStore(2);

    const first = await store.create({ state: 's1', codeVerifier: 'v1', nonce: 'n1', returnUrl: '/1' });
    vi.advanceTimersByTime(500_000);
    const second = await store.create({ state: 's2', codeVerifier: 'v2', nonce: 'n2', returnUrl: '/2' });
    vi.advanceTimersByTime(500_000);
    // s1 is now expired (1000s > 900s), s2 is live (500s). Inserting s3 should purge s1 and retain s2.
    const third = await store.create({ state: 's3', codeVerifier: 'v3', nonce: 'n3', returnUrl: '/3' });

    expect(await store.consume('s1', first.bindingToken)).toEqual(Result.fail(new AuthHandshakeNotFoundError()));
    expect(Result.isSuccess(await store.consume('s2', second.bindingToken))).toBe(true);
    expect(Result.isSuccess(await store.consume('s3', third.bindingToken))).toBe(true);

    // When all entries are live, inserting beyond capacity evicts the oldest live entry.
    const live1 = await store.create({ state: 'l1', codeVerifier: 'v1', nonce: 'n1', returnUrl: '/1' });
    const live2 = await store.create({ state: 'l2', codeVerifier: 'v2', nonce: 'n2', returnUrl: '/2' });
    const live3 = await store.create({ state: 'l3', codeVerifier: 'v3', nonce: 'n3', returnUrl: '/3' });

    expect(await store.consume('l1', live1.bindingToken)).toEqual(Result.fail(new AuthHandshakeNotFoundError()));
    expect(Result.isSuccess(await store.consume('l2', live2.bindingToken))).toBe(true);
    expect(Result.isSuccess(await store.consume('l3', live3.bindingToken))).toBe(true);
  });
});
