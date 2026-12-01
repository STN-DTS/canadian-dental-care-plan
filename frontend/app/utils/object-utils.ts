import { Predicate } from 'effect';
import type { Paths } from 'type-fest';

type GenericObject = Record<PropertyKey, unknown>;

type FlatKey<TObj> = [Paths<TObj, { bracketNotation: true; maxRecursionDepth: 20 }>] extends [never] ? string : Paths<TObj, { bracketNotation: true; maxRecursionDepth: 20 }>;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!Predicate.isObject(value)) {
    return false;
  }

  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Flattens a nested object into a single-level object with path keys.
 *
 * Uses dot notation for nested object properties and bracket notation for array
 * indices. Non-plain objects (such as `Date`, `RegExp`, `Map`, `Set`, or class
 * instances) and empty plain objects or arrays are preserved as leaf values.
 *
 * @example
 * flatKeys({ a: { b: 2, c: [{ d: 3 }, { d: 4 }] } });
 * // => { 'a.b': 2, 'a.c[0].d': 3, 'a.c[1].d': 4 }
 *
 * @param obj - The object to flatten.
 * @returns A new object with flattened path keys.
 */
export function flatKeys<TObj extends GenericObject>(obj: TObj): Record<FlatKey<TObj>, unknown> {
  const result: Record<string, unknown> = {};

  const visit = (current: unknown, prefix: string): void => {
    if (Array.isArray(current)) {
      if (current.length === 0) {
        if (prefix) {
          result[prefix] = current;
        }

        return;
      }

      for (const [index, item] of current.entries()) {
        visit(item, `${prefix}[${index}]`);
      }

      return;
    }

    if (isPlainObject(current)) {
      const entries = Object.entries(current);

      if (entries.length === 0) {
        if (prefix) {
          result[prefix] = current;
        }

        return;
      }

      for (const [key, value] of entries) {
        const nextPrefix = prefix ? `${prefix}.${key}` : key;
        visit(value, nextPrefix);
      }

      return;
    }

    if (prefix) {
      result[prefix] = current;
    }
  };

  visit(obj, '');
  return result as Record<FlatKey<TObj>, unknown>;
}
