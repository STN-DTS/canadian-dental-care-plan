// @vitest-environment node

import { RouterContextProvider } from 'react-router';

import { Option } from 'effect';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { MockProxy } from 'vitest-mock-extended';

import type { AppContainerProvider } from '~/.server/app-container-provider';
import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import { applicantContext } from '~/.server/context/applicant-context';
import type { ApplicantDto, EvidentiaryDocumentDto } from '~/.server/domain/dtos';
import type { EvidentiaryDocumentService } from '~/.server/domain/services';
import { getSessionStorage } from '~/.server/routes/data/session-storage';
import type { SessionStorages } from '~/.server/routes/data/session-storage-registry';
import type { Session } from '~/.server/web/session';
import { ErrorCodes } from '~/errors/error-codes';
import { evidentiaryDocumentsContext, getEvidentiaryDocuments } from '~/routes/protected/documents/evidentiary-documents-context.server';
import { evidentiaryDocumentsMiddleware } from '~/routes/protected/documents/evidentiary-documents-middleware.server';

vi.mock(import('~/.server/routes/data/session-storage'));

describe('evidentiaryDocumentsMiddleware', () => {
  const session = mock<Session>({ id: 'session-1' });
  const appContainer = mock<AppContainerProvider>();
  const evidentiaryDocumentService = mock<EvidentiaryDocumentService>();
  const applicant = { clientId: 'client-id-123' } as ApplicantDto;
  const document: EvidentiaryDocumentDto = {
    id: 'doc-1',
    fileName: 'proof.pdf',
    clientId: 'client-id-123',
    documentTypeId: 'type-1',
    mscaUploadDate: '2026-07-01T12:00:00Z',
    client: { id: 'client-id-123', firstName: 'Jane', lastName: 'Doe' },
    documentType: { id: 'type-1', nameEnglish: 'Proof', nameFrench: 'Preuve' },
  };

  let evidentiaryDocumentsStorage: MockProxy<SessionStorages['evidentiaryDocuments']>;

  beforeEach(() => {
    vi.clearAllMocks();
    evidentiaryDocumentsStorage = mock<SessionStorages['evidentiaryDocuments']>();
    evidentiaryDocumentsStorage.set.mockResolvedValue();
    vi.mocked(getSessionStorage).mockReturnValue(mock<SessionStorages>({ evidentiaryDocuments: evidentiaryDocumentsStorage }));
    appContainer.get.calledWith(TYPES.EvidentiaryDocumentService).mockReturnValue(evidentiaryDocumentService);
  });

  function createMiddlewareArgs(): Parameters<typeof evidentiaryDocumentsMiddleware>[0] {
    const context = new RouterContextProvider();
    const url = new URL('https://localhost:3000/en/protected/documents');
    context.set(appContext, { appContainer, session });
    context.set(applicantContext, applicant);

    return {
      context,
      params: { lang: 'en' },
      request: new Request(url),
      url,
      pattern: '/:lang/protected/documents',
    };
  }

  it('sets cached evidentiary documents in context without fetching on a session cache hit', async () => {
    evidentiaryDocumentsStorage.find.mockResolvedValue(Option.some([document]));
    const args = createMiddlewareArgs();
    const response = new Response(null, { status: 204 });
    const next = vi.fn(async () => {
      expect(getEvidentiaryDocuments(args.context)).toEqual([document]);
      return await Promise.resolve(response);
    });

    const result = await evidentiaryDocumentsMiddleware(args, next);

    expect(evidentiaryDocumentService.listEvidentiaryDocuments).not.toHaveBeenCalled();
    expect(evidentiaryDocumentsStorage.set).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledOnce();
    expect(result).toBe(response);
  });

  it('fetches and caches evidentiary documents in session storage on a miss', async () => {
    evidentiaryDocumentsStorage.find.mockResolvedValue(Option.none());
    evidentiaryDocumentService.listEvidentiaryDocuments.mockResolvedValue([document]);
    const args = createMiddlewareArgs();
    const response = new Response(null, { status: 204 });
    const next = vi.fn(async () => {
      expect(args.context.get(evidentiaryDocumentsContext)).toEqual([document]);
      return await Promise.resolve(response);
    });

    const result = await evidentiaryDocumentsMiddleware(args, next);

    expect(evidentiaryDocumentService.listEvidentiaryDocuments).toHaveBeenCalledExactlyOnceWith({ clientId: 'client-id-123' });
    expect(evidentiaryDocumentsStorage.set).toHaveBeenCalledExactlyOnceWith([document]);
    expect(getSessionStorage).toHaveBeenCalledExactlyOnceWith(session);
    expect(next).toHaveBeenCalledOnce();
    expect(result).toBe(response);
  });

  it('propagates fetch failure without writing to session storage or continuing', async () => {
    const error = new Error('Power Platform unavailable');
    evidentiaryDocumentsStorage.find.mockResolvedValue(Option.none());
    evidentiaryDocumentService.listEvidentiaryDocuments.mockRejectedValue(error);
    const next = vi.fn();

    await expect(evidentiaryDocumentsMiddleware(createMiddlewareArgs(), next)).rejects.toBe(error);

    expect(evidentiaryDocumentsStorage.set).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  });

  it('throws PLT_CTX_EVIDENTIARY_DOCUMENTS_UNAVAILABLE when getEvidentiaryDocuments is called before context is populated', () => {
    const context = new RouterContextProvider();

    expect(() => getEvidentiaryDocuments(context)).toThrowError(expect.objectContaining({ errorCode: ErrorCodes.PLT_CTX_EVIDENTIARY_DOCUMENTS_UNAVAILABLE }));
  });
});
