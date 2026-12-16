import { createMemoryRouter } from 'react-router';

import { Option } from 'effect';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { MockProxy } from 'vitest-mock-extended';

import { getSessionStorages } from '~/.server/context/session-storages-context';
import { DocumentUploadStorageKey } from '~/.server/routes/data/session-storage-keys';
import type { SessionStorages } from '~/.server/routes/data/session-storage-registry';
import { finishDocumentUploadState, loadDocumentUploadState, recordDocumentUploadAttempt, resetDocumentUploadState, startDocumentUploadState, updateDocumentUploadState } from '~/.server/routes/helpers/document-upload-route-helpers';
import type { DocumentUploadState } from '~/.server/routes/helpers/document-upload-route-helpers';

vi.mock(import('~/.server/context/session-storages-context'));

let documentUploadStorage: MockProxy<SessionStorages['documentUpload']>;

beforeEach(() => {
  documentUploadStorage = mock<SessionStorages['documentUpload']>({ sessionId: 'session-a' });
  vi.mocked(getSessionStorages).mockReturnValue(mock<SessionStorages>({ documentUpload: documentUploadStorage }));
});

const uploadId = '00000000-0000-0000-0000-000000000000';
const uploadKey = new DocumentUploadStorageKey({ flowId: uploadId });
const params = { lang: 'en' };
const uploadedDocument = { id: 'uploaded', fileName: 'uploaded.txt', fileSize: 8, documentType: 'receipt', status: 'uploaded' as const };
beforeEach(() => {
  vi.clearAllMocks();
  documentUploadStorage.set.mockResolvedValue();
  documentUploadStorage.delete.mockResolvedValue();
});

describe('document upload lifecycle', () => {
  it.each([
    { lang: 'en', destination: '/en/protected/documents', id: uploadId },
    { lang: 'fr', destination: '/fr/protege/documents', id: uploadId },
    { lang: 'en', destination: '/en/protected/documents', id: null },
    { lang: 'fr', destination: '/fr/protege/documents', id: null },
    { lang: 'en', destination: '/en/protected/documents', id: 'invalid-id' },
    { lang: 'fr', destination: '/fr/protege/documents', id: 'invalid-id' },
  ])('replaces an unavailable $lang upload flow ($id) with the listing without retaining the expired URL', async ({ lang, destination, id }) => {
    documentUploadStorage.find.mockResolvedValue(Option.none());
    const router = createMemoryRouter([{ path: '/before' }, { path: '/expired', loader: async () => await loadDocumentUploadState({ id, params: { lang } }) }, { path: destination }], { initialEntries: ['/before', '/expired'], initialIndex: 1 });

    try {
      await vi.waitFor(() => expect(router.state.location.pathname).toBe(destination));
      expect(router.state.historyAction).toBe('REPLACE');
      await router.navigate(-1);
      expect(router.state.location.pathname).toBe('/before');
    } finally {
      router.dispose();
    }
  });

  it('starts initialized with no document metadata', async () => {
    await expect(startDocumentUploadState({ id: uploadId })).resolves.toEqual({ id: uploadId, status: 'initialized', documents: [] });
  });

  it('resets an open flow and clears pending and uploaded metadata', async () => {
    documentUploadStorage.find.mockResolvedValue(Option.some({ id: uploadId, status: 'partial-upload', documents: [{ ...uploadedDocument, id: 'pending', status: 'pending' }, uploadedDocument] }));

    const state = await resetDocumentUploadState({ id: uploadId, params });

    expect(state).toEqual({ id: uploadId, status: 'initialized', documents: [] });
    expect(documentUploadStorage.set).toHaveBeenCalledExactlyOnceWith(uploadKey, state);
  });

  it('does not reset a finished flow', async () => {
    documentUploadStorage.find.mockResolvedValue(Option.some({ id: uploadId, status: 'finished', documents: [uploadedDocument] }));

    await expect(resetDocumentUploadState({ id: uploadId, params })).rejects.toThrow();
    expect(documentUploadStorage.set).not.toHaveBeenCalled();
  });

  it('remains initialized when the document list contains only pending files', async () => {
    documentUploadStorage.find.mockResolvedValue(Option.some({ id: uploadId, status: 'initialized', documents: [] }));
    const documents = [{ ...uploadedDocument, id: 'pending', status: 'pending' as const }];

    const state = await updateDocumentUploadState({ id: uploadId, params, state: { documents } });

    expect(state.status).toBe('initialized');
    expect(state.documents).toEqual(documents);
  });

  it('remains partial-upload when removal leaves successful uploads and no pending files', async () => {
    documentUploadStorage.find.mockResolvedValue(Option.some({ id: uploadId, status: 'partial-upload', documents: [uploadedDocument] }));

    const state = await updateDocumentUploadState({ id: uploadId, params, state: { documents: [uploadedDocument] } });

    expect(state.status).toBe('partial-upload');
  });

  it('finishes only after an explicit completion event with successful uploads and no pending files', async () => {
    documentUploadStorage.find.mockResolvedValue(Option.some({ id: uploadId, status: 'partial-upload', documents: [uploadedDocument] }));

    const state = await finishDocumentUploadState({ id: uploadId, params });

    expect(state.status).toBe('finished');
    expect(documentUploadStorage.set).toHaveBeenCalledWith(uploadKey, expect.objectContaining({ status: 'finished', documents: [uploadedDocument] }));
  });

  it.each<DocumentUploadState>([
    { id: uploadId, status: 'initialized', documents: [] },
    { id: uploadId, status: 'partial-upload', documents: [{ ...uploadedDocument, id: 'pending', status: 'pending' }, uploadedDocument] },
  ])('rejects completion without successful uploads or while pending files remain', async (state) => {
    documentUploadStorage.find.mockResolvedValue(Option.some(state));

    await expect(finishDocumentUploadState({ id: uploadId, params })).rejects.toThrow();
    expect(documentUploadStorage.set).not.toHaveBeenCalled();
  });

  it('loads the lifecycle status from an existing session record', async () => {
    documentUploadStorage.find.mockResolvedValue(Option.some({ id: uploadId, status: 'partial-upload', documents: [uploadedDocument] }));

    await expect(loadDocumentUploadState({ id: uploadId, params })).resolves.toMatchObject({ status: 'partial-upload' });
  });

  it.each([
    { previous: undefined, expected: 1 },
    { previous: 2, expected: 3 },
  ])('records upload attempt $expected after $previous earlier attempts', async ({ previous, expected }) => {
    documentUploadStorage.find.mockResolvedValue(Option.some({ id: uploadId, status: 'partial-upload', documents: [uploadedDocument], uploadAttemptCount: previous }));

    await expect(recordDocumentUploadAttempt({ id: uploadId, params })).resolves.toBe(expected);
    expect(documentUploadStorage.set).toHaveBeenCalledExactlyOnceWith(uploadKey, { id: uploadId, status: 'partial-upload', documents: [uploadedDocument], uploadAttemptCount: expected });
  });

  it('does not record an attempt on a finished flow', async () => {
    documentUploadStorage.find.mockResolvedValue(Option.some({ id: uploadId, status: 'finished', documents: [uploadedDocument], uploadAttemptCount: 1 }));

    await expect(recordDocumentUploadAttempt({ id: uploadId, params })).rejects.toThrow();
    expect(documentUploadStorage.set).not.toHaveBeenCalled();
  });

  it('keeps the attempt count when the flow is reset or updated', async () => {
    documentUploadStorage.find.mockResolvedValue(Option.some({ id: uploadId, status: 'partial-upload', documents: [uploadedDocument], uploadAttemptCount: 2 }));

    await expect(resetDocumentUploadState({ id: uploadId, params })).resolves.toMatchObject({ uploadAttemptCount: 2 });
    await expect(updateDocumentUploadState({ id: uploadId, params, state: { documents: [] } })).resolves.toMatchObject({ uploadAttemptCount: 2 });
  });

  it('preserves successful ISO timestamps through session serialization and completion', async () => {
    const documents = [
      { ...uploadedDocument, uploadDate: '2026-11-01T05:30:00Z' },
      { ...uploadedDocument, id: 'retry', uploadDate: '2026-11-01T06:30:00Z' },
    ];
    documentUploadStorage.find.mockResolvedValue(Option.some({ id: uploadId, status: 'partial-upload', documents: [] }));
    const updatedState = await updateDocumentUploadState({ id: uploadId, params, state: { documents } });
    const serializedState = JSON.parse(JSON.stringify(updatedState)) as DocumentUploadState;
    documentUploadStorage.find.mockResolvedValue(Option.some(serializedState));

    await expect(loadDocumentUploadState({ id: uploadId, params })).resolves.toMatchObject({ documents });
    await expect(finishDocumentUploadState({ id: uploadId, params })).resolves.toMatchObject({ documents });
  });
});
