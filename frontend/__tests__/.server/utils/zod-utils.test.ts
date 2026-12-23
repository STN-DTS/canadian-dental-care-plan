import { Redacted } from 'effect';
import { assert, describe, expect, it } from 'vitest';
import * as z from 'zod';

import { endpointPathname, optionalPositiveInt, stringToRedacted, transformFlattenedError } from '~/.server/utils/zod-utils';

describe('transformFlattenedError', () => {
  it('should transform a flattened error object with multiple fields and multiple error messages', () => {
    const flattenedError = {
      fieldErrors: {
        name: ['Name is required', 'Name is too short'],
        age: ['Age must be a number'],
      },
    };
    const expectedResult = {
      name: 'Name is required',
      age: 'Age must be a number',
    };
    const result = transformFlattenedError(flattenedError);
    expect(result).toEqual(expectedResult);
  });

  it('should transform a flattened error object with fields that have a single error message', () => {
    const flattenedError = {
      fieldErrors: {
        name: ['Name is required'],
        age: ['Age must be a number'],
      },
    };
    const expectedResult = {
      name: 'Name is required',
      age: 'Age must be a number',
    };
    const result = transformFlattenedError(flattenedError);
    expect(result).toEqual(expectedResult);
  });

  it('should transform a flattened error object with fields that have no error messages', () => {
    const flattenedError = {
      fieldErrors: {
        name: [],
        age: [],
      },
    };
    const expectedResult = {
      name: undefined,
      age: undefined,
    };
    const result = transformFlattenedError(flattenedError);
    expect(result).toEqual(expectedResult);
  });

  it('should transform an empty flattened error object', () => {
    const flattenedError = {
      fieldErrors: {},
    };
    const expectedResult = {};
    const result = transformFlattenedError(flattenedError);
    expect(result).toEqual(expectedResult);
  });
});

describe('stringToRedacted', () => {
  const schema = z.object({ name: z.string(), token: stringToRedacted });

  it('redacts selected fields after a successful parse', () => {
    const result = schema.safeParse({ name: 'Jane', token: 'secret' });

    assert(result.success);
    expect(result.data.name).toBe('Jane');
    expect(Redacted.isRedacted(result.data.token)).toBe(true);
    expect(Redacted.value(result.data.token)).toBe('secret');
  });

  it('encodes redacted fields back to raw strings', () => {
    const parsed = schema.parse({ name: 'Jane', token: 'secret' });
    expect(z.encode(schema, parsed)).toEqual({ name: 'Jane', token: 'secret' });
  });

  it('rejects invalid raw inputs', () => {
    expect(schema.safeParse({ name: 'Jane', token: 42 }).success).toBe(false);
  });
});

describe('endpointPathname', () => {
  const schema = endpointPathname('/default/{clientId}', ['clientId']);

  it.each([undefined, '', '   '])('uses the default pathname for %j', (value) => {
    expect(schema.parse(value)).toBe('/default/{clientId}');
  });

  it('trims a configured pathname', () => {
    expect(schema.parse('  /relocated/{clientId}  ')).toBe('/relocated/{clientId}');
  });

  it.each(['relocated/{clientId}', '/relocated', '/relocated/{clientId}?x=1', '/relocated/{clientId}#x', '/relo cated/{clientId}', '/relocated/{clientId}/{clientIdd}', '/relocated/{clientId}/{client-id}', '/relocated/{clientId}/{'])(
    'rejects %j',
    (value) => {
      expect(schema.safeParse(value).success).toBe(false);
    },
  );

  it('requires every placeholder and rejects placeholders on a pathname without any', () => {
    const twoPlaceholders = endpointPathname('/{a}/{b}', ['a', 'b']);

    expect(twoPlaceholders.parse('/x/{b}/{a}')).toBe('/x/{b}/{a}');
    expect(twoPlaceholders.safeParse('/x/{a}').success).toBe(false);
    expect(endpointPathname('/default').safeParse('/x/{a}').success).toBe(false);
  });
});

describe('optionalPositiveInt', () => {
  const schema = optionalPositiveInt();

  it.each([undefined, '', '   '])('resolves %j to undefined', (value) => {
    expect(schema.parse(value)).toBeUndefined();
  });

  it('parses trimmed positive integer strings', () => {
    expect(schema.parse(' 120 ')).toBe(120);
  });

  it.each(['0', '-5', '1.5', 'abc', 'Infinity'])('rejects %j', (value) => {
    expect(schema.safeParse(value).success).toBe(false);
  });
});
