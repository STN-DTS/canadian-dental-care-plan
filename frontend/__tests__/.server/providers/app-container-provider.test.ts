import { Container } from 'inversify';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { MockProxy } from 'vitest-mock-extended';

import { DefaultAppContainerProvider } from '~/.server/app-container-provider';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { serviceIdentifier } from '~/.server/utils/service-identifier-utils';

describe('DefaultAppContainerProvider', () => {
  let container: Container;
  let appContainerProvider: DefaultAppContainerProvider;

  let mockLogger: MockProxy<Logger>;

  class MockService {
    name = 'MockService';
  }
  const mockService: MockService = { name: 'MockService' };
  const mockServiceIdentifier = MockService;

  beforeEach(() => {
    mockLogger = mock<Logger>();
    vi.mocked(createLogger).mockReturnValueOnce(mockLogger);

    container = new Container();
    appContainerProvider = new DefaultAppContainerProvider(container);
  });

  describe('find', () => {
    it('should return the service instance if found', () => {
      container.bind(mockServiceIdentifier).toConstantValue(mockService);

      const result = appContainerProvider.find(mockServiceIdentifier);

      expect(result).toEqual(mockService);
      expect(mockLogger.trace).toHaveBeenCalledWith('Finding optional service', { 'cdcp.container.service.name': 'MockService' });
    });

    it('should return undefined if service is not found', () => {
      const result = appContainerProvider.find(mockServiceIdentifier);

      expect(result).toBeUndefined();
      expect(mockLogger.trace).toHaveBeenCalledWith('Finding optional service', { 'cdcp.container.service.name': 'MockService' });
    });
  });

  describe('get', () => {
    it('should return the service instance if found', () => {
      container.bind(mockServiceIdentifier).toConstantValue(mockService);

      const result = appContainerProvider.get(mockServiceIdentifier);

      expect(result).toEqual(mockService);
      expect(mockLogger.trace).toHaveBeenCalledWith('Getting required service', { 'cdcp.container.service.name': 'MockService' });
    });

    it('should throw an error if service is not found', () => {
      expect(() => appContainerProvider.get(mockServiceIdentifier)).toThrowError();
      expect(mockLogger.trace).toHaveBeenCalledWith('Getting required service', { 'cdcp.container.service.name': 'MockService' });
    });
  });

  describe('findAll', () => {
    it('should return all instances of the service if found', () => {
      const mockService1 = { name: 'MockService1' };
      const mockService2 = { name: 'MockService2' };
      const mockServiceInstances = [mockService1, mockService2];
      container.bind(mockServiceIdentifier).toConstantValue(mockService1);
      container.bind(mockServiceIdentifier).toConstantValue(mockService2);

      const result = appContainerProvider.findAll(mockServiceIdentifier);

      expect(result).toEqual(mockServiceInstances);
      expect(mockLogger.trace).toHaveBeenCalledWith('Finding all optional services', { 'cdcp.container.service.name': 'MockService' });
    });

    it('should return an empty array if no instances are found', () => {
      const result = appContainerProvider.findAll(mockServiceIdentifier);

      expect(result).toEqual([]);
      expect(mockLogger.trace).toHaveBeenCalledWith('Finding all optional services', { 'cdcp.container.service.name': 'MockService' });
    });
  });

  describe('getAll', () => {
    it('should return all instances of the service if found', () => {
      const mockService1 = { name: 'MockService1' };
      const mockService2 = { name: 'MockService2' };
      const mockServiceInstances = [mockService1, mockService2];
      container.bind(mockServiceIdentifier).toConstantValue(mockService1);
      container.bind(mockServiceIdentifier).toConstantValue(mockService2);

      const result = appContainerProvider.getAll(mockServiceIdentifier);

      expect(result).toEqual(mockServiceInstances);
      expect(mockLogger.trace).toHaveBeenCalledWith('Getting all required services', { 'cdcp.container.service.name': 'MockService' });
    });

    it('should return empty array when no instances are found', () => {
      const result = appContainerProvider.getAll(mockServiceIdentifier);
      expect(result).toHaveLength(0);
      expect(mockLogger.trace).toHaveBeenCalledWith('Getting all required services', { 'cdcp.container.service.name': 'MockService' });
    });
  });

  describe('symbol service identifiers', () => {
    it('logs the symbol description for TYPES-style service identifiers', () => {
      const symbolId = serviceIdentifier<MockService>('MockSymbolService');
      container.bind(symbolId).toConstantValue(mockService);

      expect(appContainerProvider.find(symbolId)).toEqual(mockService);
      expect(appContainerProvider.findAll(symbolId)).toEqual([mockService]);
      expect(appContainerProvider.get(symbolId)).toEqual(mockService);
      expect(appContainerProvider.getAll(symbolId)).toEqual([mockService]);

      expect(mockLogger.trace).toHaveBeenNthCalledWith(1, 'Finding optional service', { 'cdcp.container.service.name': 'MockSymbolService' });
      expect(mockLogger.trace).toHaveBeenNthCalledWith(2, 'Finding all optional services', { 'cdcp.container.service.name': 'MockSymbolService' });
      expect(mockLogger.trace).toHaveBeenNthCalledWith(3, 'Getting required service', { 'cdcp.container.service.name': 'MockSymbolService' });
      expect(mockLogger.trace).toHaveBeenNthCalledWith(4, 'Getting all required services', { 'cdcp.container.service.name': 'MockSymbolService' });
    });
  });
});
