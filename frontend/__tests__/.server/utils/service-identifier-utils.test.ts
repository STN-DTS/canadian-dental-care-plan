import { describe, expect, it } from 'vitest';

import type { ServiceIdentifier, ServiceTypesMap } from '~/.server/constants';
import { assignServiceIdentifiers, serviceIdentifier } from '~/.server/utils/service-identifier-utils';

describe('serviceIdentifier function', () => {
  it('should return a unique symbol when called with an identifier', () => {
    const result = serviceIdentifier('TestService');
    expect(result).toBeTypeOf('symbol');
    expect(result).toBe(Symbol.for('TestService'));
    expect(String(result)).toBe('Symbol(TestService)');
  });

  it('should return a default symbol when no identifier is provided', () => {
    const result = serviceIdentifier();
    expect(result).toBeTypeOf('symbol');
    expect(result).toBe(Symbol.for('unknown'));
    expect(String(result)).toBe('Symbol(unknown)');
  });
});

describe('assignServiceIdentifiers function', () => {
  it('should assign top-level and nested service identifiers using dotted key paths', () => {
    type ServiceMock = unknown;
    const TYPES = {
      TopLevelService: serviceIdentifier<ServiceMock>(),
      web: {
        validators: {
          WebValidatorMock: serviceIdentifier<ServiceMock>(),
          OtherValidatorMock: serviceIdentifier<ServiceMock>(),
        },
        services: {
          WebServiceMock: serviceIdentifier<ServiceMock>(),
        },
      },
    };

    const serviceIdentifiers = assignServiceIdentifiers(TYPES);

    expect(serviceIdentifiers.TopLevelService).toBe(Symbol.for('TopLevelService'));
    expect(serviceIdentifiers.web.validators.WebValidatorMock).toBe(Symbol.for('web.validators.WebValidatorMock'));
    expect(serviceIdentifiers.web.validators.OtherValidatorMock).toBe(Symbol.for('web.validators.OtherValidatorMock'));
    expect(serviceIdentifiers.web.services.WebServiceMock).toBe(Symbol.for('web.services.WebServiceMock'));
  });

  it('should not mutate the original types object or its nested objects', () => {
    type WebValidatorMock = unknown;
    const originalSymbol = Symbol.for('WebValidatorMock') as unknown as ServiceIdentifier<WebValidatorMock>;
    const TYPES = {
      web: {
        validators: {
          WebValidatorMock: originalSymbol,
        },
      },
    };

    const serviceIdentifiers = assignServiceIdentifiers(TYPES);

    expect(serviceIdentifiers).not.toBe(TYPES);
    expect(serviceIdentifiers.web).not.toBe(TYPES.web);
    expect(serviceIdentifiers.web.validators).not.toBe(TYPES.web.validators);
    expect(TYPES.web.validators.WebValidatorMock).toBe(originalSymbol);
  });

  it('should return an empty object when given an empty types object', () => {
    expect(assignServiceIdentifiers({})).toEqual({});
  });

  it('should throw when a leaf value is not a symbol', () => {
    const invalidTopLevel = {
      BadService: 'not-a-symbol',
    } as unknown as ServiceTypesMap;

    const invalidNested = {
      web: {
        validators: {
          BadValidator: null,
        },
      },
    } as unknown as ServiceTypesMap;

    const invalidArray = {
      web: {
        items: [],
      },
    } as unknown as ServiceTypesMap;

    expect(() => assignServiceIdentifiers(invalidTopLevel)).toThrow('Expected "BadService" to be a symbol');
    expect(() => assignServiceIdentifiers(invalidNested)).toThrow('Expected "web.validators.BadValidator" to be a symbol');
    expect(() => assignServiceIdentifiers(invalidArray)).toThrow('Expected "web.items" to be a symbol');
  });
});
