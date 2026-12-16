import { data, replace } from 'react-router';

// session.id is currently an incubating OpenTelemetry convention.
import { ATTR_SESSION_ID } from '@opentelemetry/semantic-conventions/incubating';
import { Option } from 'effect';
import * as z from 'zod';

import { getSessionStorages } from '~/.server/context/session-storages-context';
import { createLogger } from '~/.server/logging';
import { ATTR_CDCP_REDIRECT_TARGET, ATTR_CDCP_SESSION_KEY } from '~/.server/logging/log-attributes';
import { DocumentUploadStorageKey } from '~/.server/routes/data/session-storage-keys';
import { getPathById } from '~/utils/route-utils';

export type DocumentUploadStateSessionKey = `document-upload-flow-${string}`;

export interface SubmittedDocument {
  readonly id: string;
  readonly fileName: string;
  readonly documentType: string;
  readonly fileSize: number;
  readonly status: 'pending' | 'uploaded';
  readonly uploadDate?: string;
}

export interface DocumentUploadState {
  readonly id: string;
  readonly status: 'initialized' | 'partial-upload' | 'finished';
  readonly documents: ReadonlyArray<SubmittedDocument>;
  /** Number of upload submissions recorded for this flow; absent until the first submission. */
  readonly uploadAttemptCount?: number;
}

/**
 * Gets the document upload store for the current session.
 *
 * @returns The document upload store for the current session.
 */
function getSessionStore() {
  const sessionStorages = getSessionStorages();
  return sessionStorages.documentUpload;
}

/**
 * Schema for validating UUID.
 */
const idSchema = z.uuid();

type DocumentUploadStateParams = {
  lang: string;
};

export function getDocumentUploadStateIdFromUrl(url: string | URL) {
  const { searchParams } = new URL(url);
  return searchParams.get('id');
}

interface LoadStateArgs {
  id: string | null;
  params: DocumentUploadStateParams;
}

/**
 * Loads document upload state.
 * @param args - The arguments.
 * @returns The loaded state.
 * @throws A replacement redirect to the localized documents listing if the ID or flow is unavailable.
 */
export async function loadDocumentUploadState({ id, params }: LoadStateArgs): Promise<DocumentUploadState> {
  const log = createLogger('document-upload-route-helpers/loadDocumentUploadState');
  const documentsIndexUrl = getPathById('protected/documents/index', params);
  const sessionStore = getSessionStore();

  const parsedId = idSchema.safeParse(id);

  if (!parsedId.success) {
    log.debug('Invalid document upload flow ID; redirecting to documents index', { [ATTR_CDCP_REDIRECT_TARGET]: documentsIndexUrl, [ATTR_SESSION_ID]: sessionStore.sessionId });
    throw replace(documentsIndexUrl);
  }

  const stateOption = await sessionStore.find(new DocumentUploadStorageKey({ flowId: parsedId.data }));

  if (Option.isNone(stateOption)) {
    log.debug('Document upload session state not found; redirecting to documents index', {
      [ATTR_CDCP_REDIRECT_TARGET]: documentsIndexUrl,
      [ATTR_CDCP_SESSION_KEY]: parsedId.data,
      [ATTR_SESSION_ID]: sessionStore.sessionId,
    });
    throw replace(documentsIndexUrl);
  }

  return stateOption.value;
}

interface StartStateArgs {
  id: string;
}

/**
 * Starts document upload state.
 * @param args - The arguments.
 * @returns The initial document upload state.
 */
export async function startDocumentUploadState({ id }: StartStateArgs): Promise<DocumentUploadState> {
  const log = createLogger('document-upload-route-helpers/startDocumentUploadState');
  const parsedId = idSchema.parse(id);

  const initialState: DocumentUploadState = {
    id: parsedId,
    status: 'initialized',
    documents: [],
  };

  const sessionStore = getSessionStore();
  await sessionStore.set(new DocumentUploadStorageKey({ flowId: parsedId }), initialState);
  log.debug('Document upload session state started', { [ATTR_CDCP_SESSION_KEY]: parsedId, [ATTR_SESSION_ID]: sessionStore.sessionId });
  return initialState;
}

interface ResetStateArgs {
  id: string;
  params: DocumentUploadStateParams;
}

/**
 * Resets document upload state.
 * @param args - The arguments.
 * @returns The reset document upload state.
 */
export async function resetDocumentUploadState({ id, params }: ResetStateArgs): Promise<DocumentUploadState> {
  const log = createLogger('document-upload-route-helpers/resetDocumentUploadState');
  const currentState = await loadDocumentUploadState({ id, params });

  if (currentState.status === 'finished') {
    throw data(null, { status: 409 });
  }

  const resettedState: DocumentUploadState = {
    ...currentState,
    status: 'initialized',
    documents: [],
  };

  const sessionStore = getSessionStore();
  await sessionStore.set(new DocumentUploadStorageKey({ flowId: currentState.id }), resettedState);
  log.debug('Document upload session state reset', { [ATTR_CDCP_SESSION_KEY]: currentState.id, [ATTR_SESSION_ID]: sessionStore.sessionId });
  return resettedState;
}

interface UpdateStateArgs {
  id: string;
  params: DocumentUploadStateParams;
  state: Pick<DocumentUploadState, 'documents'>;
}

/**
 * Updates document upload state.
 * @param args - The arguments.
 * @returns The updated document upload state.
 */
export async function updateDocumentUploadState({ id, state, params }: UpdateStateArgs): Promise<DocumentUploadState> {
  const log = createLogger('document-upload-route-helpers/updateDocumentUploadState');
  const currentState = await loadDocumentUploadState({ id, params });

  if (currentState.status === 'finished') {
    throw data(null, { status: 409 });
  }

  const newState: DocumentUploadState = {
    ...currentState,
    status: state.documents.some((document) => document.status === 'uploaded') ? 'partial-upload' : 'initialized',
    documents: state.documents,
  };

  const sessionStore = getSessionStore();
  await sessionStore.set(new DocumentUploadStorageKey({ flowId: currentState.id }), newState);

  log.debug('Document upload session state updated', { [ATTR_CDCP_SESSION_KEY]: currentState.id, [ATTR_SESSION_ID]: sessionStore.sessionId });
  return newState;
}

interface RecordAttemptArgs {
  id: string;
  params: DocumentUploadStateParams;
}

/**
 * Records one upload submission for the flow. Resetting the form keeps the count.
 * @param args - The arguments.
 * @returns The attempt number of this submission, starting at 1.
 * @throws If the flow has already finished.
 */
export async function recordDocumentUploadAttempt({ id, params }: RecordAttemptArgs): Promise<number> {
  const currentState = await loadDocumentUploadState({ id, params });

  if (currentState.status === 'finished') {
    throw data(null, { status: 409 });
  }

  const uploadAttemptCount = (currentState.uploadAttemptCount ?? 0) + 1;
  await getSessionStore().set(new DocumentUploadStorageKey({ flowId: currentState.id }), { ...currentState, uploadAttemptCount } satisfies DocumentUploadState);
  return uploadAttemptCount;
}

export async function finishDocumentUploadState({ id, params }: LoadStateArgs): Promise<DocumentUploadState> {
  const currentState = await loadDocumentUploadState({ id, params });

  if (currentState.status === 'finished' || !currentState.documents.some((document) => document.status === 'uploaded') || currentState.documents.some((document) => document.status === 'pending')) {
    throw data(null, { status: 409 });
  }

  const finishedState: DocumentUploadState = { ...currentState, status: 'finished' };
  await getSessionStore().set(new DocumentUploadStorageKey({ flowId: currentState.id }), finishedState);
  return finishedState;
}

interface ClearStateArgs {
  id: string;
  params: DocumentUploadStateParams;
}

/**
 * Clears document upload state.
 * @param args - The arguments.
 */
export async function clearDocumentUploadState({ id, params }: ClearStateArgs): Promise<void> {
  const log = createLogger('document-upload-route-helpers/clearDocumentUploadState');
  const state = await loadDocumentUploadState({ id, params });
  const sessionStore = getSessionStore();
  await sessionStore.delete(new DocumentUploadStorageKey({ flowId: state.id }));
  log.debug('Document upload session state cleared', { [ATTR_CDCP_SESSION_KEY]: state.id, [ATTR_SESSION_ID]: sessionStore.sessionId });
}

export function getDocumentUploadFormUrl(id: string, params: DocumentUploadStateParams) {
  return getPathById('protected/documents/upload/upload-form', { ...params, id });
}

export function getDocumentUploadSubmittedUrl(id: string, params: DocumentUploadStateParams) {
  return getPathById('protected/documents/upload/upload-submitted', { ...params, id });
}
