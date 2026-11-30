import type { Logger as BentoLogger } from 'bentocache/types';

import type { Logger } from '~/.server/logging';

type BentoLogObject = Record<string, unknown>;
type BentoLogLevel = 'debug' | 'error' | 'info' | 'trace' | 'warn';

/**
 * Adapts the application logger to BentoCache's Pino-compatible logger API.
 *
 * BentoCache metadata can contain cache keys and raw error objects, so only its
 * fixed message is forwarded. Fatal messages use the application's error level.
 * Metadata-bearing DEBUG records are redundant internal operations and omitted;
 * application cache-event diagnostics keep their configured levels.
 *
 * @param logger - The application logger that receives BentoCache diagnostics.
 * @returns A logger accepted by BentoCache.
 */
export function createBentoLogger(logger: Logger): BentoLogger {
  let failureReported = false;

  const write = (level: BentoLogLevel, objectOrMessage: string | BentoLogObject, message?: string): void => {
    const logMessage = typeof objectOrMessage === 'string' ? objectOrMessage : message;
    const isInternalDiagnostic = level === 'debug' && typeof objectOrMessage !== 'string';

    if (logMessage === undefined || isInternalDiagnostic) {
      return;
    }

    const isFactoryDiagnostic = level === 'info' && (logMessage === 'running factory' || logMessage.startsWith('running factory with ') || logMessage === 'factory success');

    try {
      logger[isFactoryDiagnostic ? 'trace' : level](logMessage);
    } catch {
      if (!failureReported) {
        failureReported = true;

        try {
          logger.error('BentoCache diagnostic logging failed');
        } catch {
          process.emitWarning('BentoCache diagnostic logging failed');
        }
      }
    }
  };

  const bentoLogger: BentoLogger = {
    trace: (objectOrMessage: string | BentoLogObject, message?: string) => write('trace', objectOrMessage, message),
    debug: (objectOrMessage: string | BentoLogObject, message?: string) => write('debug', objectOrMessage, message),
    info: (objectOrMessage: string | BentoLogObject, message?: string) => write('info', objectOrMessage, message),
    warn: (objectOrMessage: string | BentoLogObject, message?: string) => write('warn', objectOrMessage, message),
    error: (objectOrMessage: string | BentoLogObject, message?: string) => write('error', objectOrMessage, message),
    fatal: (objectOrMessage: string | BentoLogObject, message?: string) => write('error', objectOrMessage, message),
    child: () => bentoLogger,
  };

  return bentoLogger;
}
