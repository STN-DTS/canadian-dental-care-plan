import { Array, Predicate, Record, String } from 'effect';

/**
 * Checks if a value is empty.
 *
 * Supports: strings, arrays, objects, maps, sets, typed arrays.
 *
 * @param value - The value to check.
 * @returns Returns `true` if `value` is empty, else `false`.
 */
export function isEmpty(value: string | object | null | undefined): boolean {
  // 1. null or undefined
  if (Predicate.isNullish(value)) {
    return true;
  }

  // 2. strings
  if (Predicate.isString(value)) {
    return String.isEmpty(value);
  }

  // 3. arrays (including readonly arrays)
  if (Array.isArray(value)) {
    return Array.isReadonlyArrayEmpty(value);
  }

  // 4. typed arrays (Uint8Array, Int32Array, Float64Array, DataView, etc.)
  if (ArrayBuffer.isView(value)) {
    return value.byteLength === 0;
  }

  // 5. native Maps and Sets
  if (value instanceof Map || value instanceof Set) {
    return value.size === 0;
  }

  // 6. plain objects / records
  if (Predicate.isObject(value)) {
    return Record.isEmptyRecord(value);
  }

  return false;
}
