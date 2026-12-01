import type { MiddlewareFunction } from 'react-router';

import { Option } from 'effect';

import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import { getApplicant } from '~/.server/context/applicant-context';
import { getSessionStorages } from '~/.server/context/session-storages-context';

import { evidentiaryDocumentsContext } from './evidentiary-documents-context.server';

/**
 * Resolves the current applicant's evidentiary documents into React Router context.
 *
 * Reads unlocalized `EvidentiaryDocumentDto` records from the session-scoped
 * `EVIDENTIARY_DOCUMENTS` storage first so locale switches reuse the same cached list.
 * On a cache miss, fetches the list from `EvidentiaryDocumentService` and persists it in
 * session storage before continuing.
 *
 * Must run after `applicantMiddleware` so `getApplicant(context)` is available.
 *
 * @param args - React Router middleware arguments providing the request context.
 * @param next - Invokes downstream middleware and the matched route loader or action.
 * @returns The downstream response after populating `evidentiaryDocumentsContext`.
 */
export const evidentiaryDocumentsMiddleware: MiddlewareFunction<Response> = async ({ context }, next) => {
  const evidentiaryDocumentsStorage = getSessionStorages(context).evidentiaryDocuments;
  const cachedDocuments = await evidentiaryDocumentsStorage.find();

  let evidentiaryDocuments = Option.getOrUndefined(cachedDocuments);

  if (!evidentiaryDocuments) {
    const { appContainer } = context.get(appContext);
    const applicant = getApplicant(context);
    evidentiaryDocuments = await appContainer.get(TYPES.EvidentiaryDocumentService).listEvidentiaryDocuments({ clientId: applicant.clientId });
    await evidentiaryDocumentsStorage.set(evidentiaryDocuments);
  }

  context.set(evidentiaryDocumentsContext, evidentiaryDocuments);
  return await next();
};
