import { metrics, trace } from '@opentelemetry/api';
import { AggregationTemporality, InMemoryMetricExporter, MeterProvider, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { ATTR_ERROR_TYPE } from '@opentelemetry/semantic-conventions';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockProxy } from 'vitest-mock-extended';
import { mock } from 'vitest-mock-extended';

import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { DefaultInstrumentationService } from '~/.server/observability/instrumentation-service';

describe('DefaultInstrumentationService', () => {
  let service: DefaultInstrumentationService;
  let mockLogger: MockProxy<Logger>;

  beforeEach(() => {
    mockLogger = mock<Logger>();
    vi.mocked(createLogger).mockReturnValueOnce(mockLogger);

    service = new DefaultInstrumentationService({ OTEL_SERVICE_NAME: 'test-service', BUILD_VERSION: '1.0.0' });

    // Reset the mock before each test
    vi.clearAllMocks();
  });

  describe('sanitizeMetricName', () => {
    it('should return the original name if it is valid', () => {
      const validName = 'valid.metric.name';
      expect(service['sanitizeMetricName'](validName)).toBe(validName);
      expect(mockLogger.warn).not.toHaveBeenCalled();
    });

    it('should replace invalid characters with underscore', () => {
      const invalidCharsName = 'name with spaces!';
      expect(service['sanitizeMetricName'](invalidCharsName)).toBe('name_with_spaces_');
      expect(mockLogger.warn).toHaveBeenCalledWith('Invalid metric name sanitized', { [ATTR_ERROR_TYPE]: 'invalid_metric_name' });
    });

    it('should strip leading non-letter characters', () => {
      const leadingInvalidName = '123invalid';
      expect(service['sanitizeMetricName'](leadingInvalidName)).toBe('invalid');
      expect(mockLogger.warn).toHaveBeenCalledWith('Invalid metric name sanitized', { [ATTR_ERROR_TYPE]: 'invalid_metric_name' });
    });

    it('should truncate the name to 255 characters', () => {
      const longName = 'a'.repeat(300);
      const truncatedName = 'a'.repeat(255);
      expect(service['sanitizeMetricName'](longName)).toBe(truncatedName);
      expect(mockLogger.warn).toHaveBeenCalledWith('Invalid metric name sanitized', { [ATTR_ERROR_TYPE]: 'invalid_metric_name' });
    });

    it('should handle a combination of invalid characters', () => {
      const complexInvalidName = '  $Invalid Name with#SpecialChars  ';
      expect(service['sanitizeMetricName'](complexInvalidName)).toBe('Invalid_Name_with_SpecialChars__');
      expect(mockLogger.warn).toHaveBeenCalledWith('Invalid metric name sanitized', { [ATTR_ERROR_TYPE]: 'invalid_metric_name' });
    });

    it('should handle leading and trailing invalid characters', () => {
      const leadingTrailingInvalid = '!!!test_name!!!';
      expect(service['sanitizeMetricName'](leadingTrailingInvalid)).toBe('test_name___');
      expect(mockLogger.warn).toHaveBeenCalledWith('Invalid metric name sanitized', { [ATTR_ERROR_TYPE]: 'invalid_metric_name' });
    });
  });

  describe('metric helpers', () => {
    it('keeps span callbacks synchronous and uses the configured version for default and explicit scopes', () => {
      const getTracer = vi.spyOn(trace, 'getTracer');

      try {
        expect(service.startActiveSpan('cdcp.test.span', {}, () => 'result')).toBe('result');
        expect(getTracer).toHaveBeenCalledWith('test-service', '1.0.0');

        expect(service.startActiveSpan('cdcp.test.custom', {}, () => 42, 'custom-scope')).toBe(42);
        expect(getTracer).toHaveBeenCalledWith('custom-scope', '1.0.0');
      } finally {
        getTracer.mockRestore();
      }
    });

    it('records delta histogram measurements and counter increments through OpenTelemetry', async () => {
      const exporter = new InMemoryMetricExporter(AggregationTemporality.DELTA);
      const reader = new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 60_000 });
      const provider = new MeterProvider({ readers: [reader] });
      metrics.setGlobalMeterProvider(provider);

      try {
        service.recordHistogram('cdcp.test.duration', 0.25, { 'cdcp.operation.name': 'test.op' }, { unit: 's', advice: { explicitBucketBoundaries: [0.1, 0.5, 1] } });
        service.incrementCounter('cdcp.test.retries', { 'cdcp.operation.name': 'test.op' });

        await provider.forceFlush();

        const scopeMetrics = exporter.getMetrics().flatMap((resourceMetrics) => resourceMetrics.scopeMetrics);
        expect(scopeMetrics).toEqual(expect.arrayContaining([expect.objectContaining({ scope: expect.objectContaining({ name: 'test-service', version: '1.0.0' }) })]));
        const metricsList = scopeMetrics.flatMap((scope) => scope.metrics);
        const histogram = metricsList.find((metric) => metric.descriptor.name === 'cdcp.test.duration');
        const counter = metricsList.find((metric) => metric.descriptor.name === 'cdcp.test.retries');

        expect(histogram?.descriptor.unit).toBe('s');
        expect(histogram?.dataPoints[0]).toMatchObject({
          attributes: { 'cdcp.operation.name': 'test.op' },
          value: {
            buckets: {
              boundaries: [0.1, 0.5, 1],
              counts: [0, 1, 0, 0],
            },
            count: 1,
            sum: 0.25,
          },
        });
        expect(counter?.dataPoints[0]).toMatchObject({
          attributes: { 'cdcp.operation.name': 'test.op' },
          value: 1,
        });
      } finally {
        await provider.shutdown();
        metrics.disable();
      }
    });
  });
});
