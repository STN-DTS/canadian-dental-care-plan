import type { TransformableInfo } from 'logform';
import { LEVEL, MESSAGE, SPLAT } from 'triple-beam';
import { describe, expect, it, vi } from 'vitest';

import type { Logger } from '~/.server/logging/logger';
import { DefaultLogger } from '~/.server/logging/logger-default';
import { defaultsConfig } from '~/.server/logging/logging-config';
import { createWinstonInstance } from '~/.server/logging/winston-factory';
import { AppError } from '~/errors/app-error';
import { ErrorCodes } from '~/errors/error-codes';

describe('DefaultLogger', () => {
  it.each(['development', 'production'])('retains a fixed message and typed structured fields in %s console output', async (environment) => {
    vi.stubEnv('NODE_ENV', environment);
    const winston = createWinstonInstance({ ...defaultsConfig, LOG_LEVEL: 'info', AUDIT_LOG_ENABLED: false });
    const transport = winston.transports[0];

    if (!transport) {
      throw new Error('Expected a console transport');
    }

    try {
      const entries: TransformableInfo[] = [];
      transport.on('logged', (info: TransformableInfo) => entries.push(info));
      const logger: Logger = new DefaultLogger(winston, 'structured-event');

      const fields = Object.freeze({
        'org.event.category': 'application',
        'org.operation.outcome': 'success',
        'org.retry.count': 2,
        'url.path': '/en/documents/upload',
      });
      logger.info('Dependency request finished', fields);

      await new Promise<void>((resolve) => setImmediate(resolve));
      const entry = entries.find((info) => info.message === 'Dependency request finished');
      expect(entry).toMatchObject({
        message: 'Dependency request finished',
        'org.event.category': 'application',
        'org.operation.outcome': 'success',
        'org.retry.count': 2,
        'url.path': '/en/documents/upload',
      });
      expect(String(entry?.[MESSAGE])).toContain('Dependency request finished');
      expect(String(entry?.[MESSAGE])).toContain('org.retry.count');
      expect(Object.getOwnPropertySymbols(entry ?? {})).not.toContain(SPLAT);
      expect(fields['url.path']).toBe('/en/documents/upload');
      expect(String(entry?.[MESSAGE])).toContain('/en/documents/upload');

      const metadata = environment === 'production' ? JSON.parse(String(entry?.[MESSAGE])) : entry;
      expect(metadata).toMatchObject({ 'org.retry.count': 2 });
    } finally {
      winston.close();
      vi.unstubAllEnvs();
    }
  });

  it('skips building entries for levels no transport accepts', () => {
    const winston = createWinstonInstance({ ...defaultsConfig, LOG_LEVEL: 'info', AUDIT_LOG_ENABLED: false });
    const log = vi.spyOn(winston, 'log');
    const logger: Logger = new DefaultLogger(winston, 'level-filter');

    try {
      logger.debug('Filtered diagnostic', { 'org.retry.count': 1 });
      logger.info('Accepted diagnostic');

      expect(log).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ level: 'info', message: 'Accepted diagnostic' }));
    } finally {
      winston.close();
    }
  });

  it.each([
    { name: 'without metadata', meta: undefined },
    { name: 'with metadata', meta: { 'error.type': 'synthetic_failure' } },
  ])('passes an Error to the errors format as the message $name', async ({ meta }) => {
    const winston = createWinstonInstance({ ...defaultsConfig, LOG_LEVEL: 'info', AUDIT_LOG_ENABLED: false });
    const transport = winston.transports[0];

    if (!transport) {
      throw new Error('Expected a console transport');
    }

    try {
      const entries: TransformableInfo[] = [];
      transport.on('logged', (info: TransformableInfo) => entries.push(info));
      const logger: Logger = new DefaultLogger(winston, 'error-event');
      const error = new AppError('Synthetic failure', ErrorCodes.DEV_TEST_ERROR);

      if (meta) {
        logger.error(error, meta);
      } else {
        logger.error(error);
      }

      await new Promise<void>((resolve) => setImmediate(resolve));
      const errorEntries = entries.filter((info) => info[LEVEL] === 'error');
      expect(errorEntries).toHaveLength(1);
      expect(errorEntries[0]).toMatchObject({
        correlationId: error.correlationId,
        errorCode: error.errorCode,
        httpStatusCode: error.httpStatusCode,
        message: 'Synthetic failure',
        name: error.name,
        stack: error.stack,
        ...meta,
      });
      expect(String(errorEntries[0]?.[MESSAGE])).toContain(String(error.stack).split('\n')[1]?.trim());
    } finally {
      winston.close();
    }
  });

  it.each(['info', 'http'] as const)('filters successful HTTP completions only at the info threshold, using %s', async (level) => {
    const winston = createWinstonInstance({ ...defaultsConfig, LOG_LEVEL: level, AUDIT_LOG_ENABLED: false });
    const transport = winston.transports[0];

    if (!transport) {
      throw new Error('Expected a console transport');
    }

    try {
      const messages: string[] = [];
      transport.on('logged', (info: TransformableInfo) => messages.push(String(info[MESSAGE])));
      const logger = new DefaultLogger(winston, 'requestLoggerMiddleware');

      logger.audit('audit-event');
      logger.error('error-event');
      logger.warn('warn-event');
      logger.http('request-event');
      logger.info('info-event');
      logger.debug('debug-event');
      logger.trace('trace-event');

      await new Promise<void>((resolve) => setImmediate(resolve));
      const output = messages.join('');
      expect(output).toContain('audit-event');
      expect(output).toContain('error-event');
      expect(output).toContain('warn-event');
      expect(output.includes('request-event')).toBe(level === 'http');
      expect(output).toContain('info-event');
      expect(output).not.toContain('debug-event');
      expect(output).not.toContain('trace-event');
      expect(logger.http).toBeTypeOf('function');
      expect(winston.levels).toHaveProperty('http');
    } finally {
      winston.close();
    }
  });
});
