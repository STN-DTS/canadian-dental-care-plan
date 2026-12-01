import { describe, expect, it } from 'vitest';

import { isEmpty } from '~/utils/predicate-utils';

describe('isEmpty', () => {
  it('returns true for null and undefined', () => {
    expect(isEmpty(null)).toBe(true);
    expect(isEmpty(undefined)).toBe(true);
  });

  it('handles strings', () => {
    expect(isEmpty('')).toBe(true);
    expect(isEmpty(' ')).toBe(false);
    expect(isEmpty('abc')).toBe(false);
  });

  it('handles arrays and readonly arrays', () => {
    const emptyReadonly: readonly number[] = [];
    const nonEmptyReadonly: readonly number[] = [1, 2, 3];

    expect(isEmpty([])).toBe(true);
    expect(isEmpty([1, 2, 3])).toBe(false);
    expect(isEmpty(emptyReadonly)).toBe(true);
    expect(isEmpty(nonEmptyReadonly)).toBe(false);
  });

  it('handles typed arrays and DataView', () => {
    expect(isEmpty(new Uint8Array(0))).toBe(true);
    expect(isEmpty(new Uint8Array([1, 2]))).toBe(false);
    expect(isEmpty(new Int32Array(0))).toBe(true);
    expect(isEmpty(new Int32Array([42]))).toBe(false);
    expect(isEmpty(new DataView(new ArrayBuffer(0)))).toBe(true);
    expect(isEmpty(new DataView(new ArrayBuffer(4)))).toBe(false);
  });

  it('handles Maps and Sets', () => {
    expect(isEmpty(new Map())).toBe(true);
    expect(isEmpty(new Map([['a', 1]]))).toBe(false);
    expect(isEmpty(new Set())).toBe(true);
    expect(isEmpty(new Set([1]))).toBe(false);
  });

  it('handles plain objects and null-prototype objects', () => {
    expect(isEmpty({})).toBe(true);
    expect(isEmpty({ a: 1 })).toBe(false);
    expect(isEmpty(Object.create(null) as object)).toBe(true);
  });
});
