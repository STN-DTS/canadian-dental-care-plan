import { createContext } from 'react-router';
import type { RouterContextProvider } from 'react-router';

import type { EvidentiaryDocumentDto } from '~/.server/domain/dtos';
import { getContext } from '~/.server/middlewares/context-storage';
import { throwAppError } from '~/.server/utils/error-utils';
import { ErrorCodes } from '~/errors/error-codes';

/**
 * Read-only list of unlocalized evidentiary documents stored in React Router context
 * for the active request.
 */
type EvidentiaryDocumentsContext = ReadonlyArray<EvidentiaryDocumentDto>;

/**
 * React Router context holding the current applicant's evidentiary documents.
 *
 * Populated by `evidentiaryDocumentsMiddleware` from session storage (or fetched and
 * cached on a miss) so routes under `/protected/documents` can localize and render the
 * list without re-fetching.
 */
export const evidentiaryDocumentsContext = createContext<EvidentiaryDocumentsContext | null>(null);

/**
 * Retrieves the current applicant's unlocalized evidentiary documents from React Router context.
 *
 * @param context - Optional router context provider. Defaults to the current request context.
 * @returns Evidentiary documents for the current applicant.
 * @throws {AppError} With `PLT_CTX_EVIDENTIARY_DOCUMENTS_UNAVAILABLE` when
 * `evidentiaryDocumentsContext` has not been populated.
 */
export function getEvidentiaryDocuments(context?: Readonly<RouterContextProvider>): EvidentiaryDocumentsContext {
  const ctx = context ?? getContext();
  const evidentiaryDocuments = ctx.get(evidentiaryDocumentsContext);

  if (!evidentiaryDocuments) {
    throwAppError('Evidentiary documents context is not available. Ensure that evidentiary documents have been set in the context.', ErrorCodes.PLT_CTX_EVIDENTIARY_DOCUMENTS_UNAVAILABLE);
  }

  return evidentiaryDocuments;
}
