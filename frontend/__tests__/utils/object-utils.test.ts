import { describe, expect, it } from 'vitest';

import { flatKeys } from '~/utils/object-utils';

describe('flatKeys', () => {
  it('flattens nested objects and arrays with dot and bracket notation', () => {
    const input = {
      a: {
        b: 2,
        c: [{ d: 3 }, { d: 4 }],
      },
    };

    expect(flatKeys(input)).toEqual({
      'a.b': 2,
      'a.c[0].d': 3,
      'a.c[1].d': 4,
    });
  });

  it('handles top-level primitives and symbols', () => {
    const sym = Symbol('id');
    const input = {
      str: 'hello',
      num: 0,
      bool: false,
      nil: null,
      undef: undefined,
      sym,
    };

    expect(flatKeys(input)).toEqual({
      str: 'hello',
      num: 0,
      bool: false,
      nil: null,
      undef: undefined,
      sym,
    });
  });

  it('returns an empty object for an empty root object', () => {
    expect(flatKeys({})).toEqual({});
  });

  it('preserves empty nested objects and empty arrays as leaf values', () => {
    expect(flatKeys({ a: {}, b: [] })).toEqual({
      a: {},
      b: [],
    });
  });

  it('treats non-plain objects as leaf values', () => {
    const date = new Date('2026-01-01T00:00:00.000Z');
    const regex = /abc/;
    const map = new Map([['k', 1]]);
    const set = new Set([1, 2]);

    expect(flatKeys({ date, regex, map, set })).toEqual({
      date,
      regex,
      map,
      set,
    });
  });

  it('flattens null-prototype objects', () => {
    const nested = Object.create(null) as Record<string, unknown>;
    nested.leaf = 'value';

    expect(flatKeys({ root: nested })).toEqual({
      'root.leaf': 'value',
    });
  });
});
