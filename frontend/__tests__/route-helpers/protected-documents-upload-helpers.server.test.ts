import { RouterContextProvider } from 'react-router';

import { Option } from 'effect';
import type { TFunction } from 'i18next';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock, mockFn } from 'vitest-mock-extended';

import type { AppContainerProvider } from '~/.server/app-container-provider';
import { TYPES } from '~/.server/constants';
import { getAppContext } from '~/.server/context/app-context';
import { getApplicant } from '~/.server/context/applicant-context';
import { userContext } from '~/.server/context/user-context';
import type { DocumentUploadService } from '~/.server/domain/services';
import { findContext, getContext, getUrl } from '~/.server/middlewares/context-storage';
import { getFixedT, getLocale } from '~/.server/utils/locale-utils';
import { ErrorCodes } from '~/errors/error-codes';
import type { DocumentUploadSchemaOutput } from '~/route-helpers/protected-documents-upload-helpers';
import { uploadDocuments, validateDocumentContents } from '~/route-helpers/protected-documents-upload-helpers.server';
import { arrayBufferToBase64, isFileContentTypeAllowed } from '~/utils/file-utils';

vi.mock(import('~/.server/context/app-context'));
vi.mock(import('~/.server/context/applicant-context'));
vi.mock(import('~/.server/utils/locale-utils'), () => ({ getFixedT: vi.fn(), getLocale: vi.fn() }));
vi.mock(import('~/.server/middlewares/context-storage'));
vi.mock(import('~/utils/file-utils'), async (importOriginal) => ({
  ...(await importOriginal()),
  arrayBufferToBase64: vi.fn(),
  isFileContentTypeAllowed: vi.fn(),
}));

const documentUploadServiceMock = mock<DocumentUploadService>();
const appContainerMock = mock<AppContainerProvider>();
const tMock = mockFn<TFunction<'documents'>>();

const translations = {
  upload: {
    errorMessage: {
      invalidFileContent: 'invalid file content',
      invalidFileType: 'invalid file type',
      contentValidationError: 'content validation error',
      uploadFailed: 'upload failed',
      uploadError: 'upload error',
      scanFailed: 'file not safe',
    },
  },
};

const getAppContextMock = vi.mocked(getAppContext, { partial: true });
const getApplicantMock = vi.mocked(getApplicant, { partial: true });
const getFixedTMock = vi.mocked(getFixedT);
const getLocaleMock = vi.mocked(getLocale);
const findContextMock = vi.mocked(findContext);
const getContextMock = vi.mocked(getContext);
const getUrlMock = vi.mocked(getUrl);
const arrayBufferToBase64Mock = vi.mocked(arrayBufferToBase64);
const isFileContentTypeAllowedMock = vi.mocked(isFileContentTypeAllowed);

beforeEach(() => {
  vi.clearAllMocks();
  documentUploadServiceMock.uploadDocument.mockReset();
  documentUploadServiceMock.scanDocument.mockReset();
  tMock.mockImplementation((selector) => selector(translations as never));
  getAppContextMock.mockReturnValue({ appContainer: appContainerMock });
  getApplicantMock.mockReturnValue({ clientNumber: 'client-123' });
  const context = new RouterContextProvider();
  context.set(userContext, { id: 'user-123', mocked: false, sin: '000000000' });
  getContextMock.mockReturnValue(context);
  findContextMock.mockReturnValue(Option.none());
  getUrlMock.mockReturnValue(new URL('https://example.test/en/documents'));
  getLocaleMock.mockReturnValue('en');
  getFixedTMock.mockResolvedValue(tMock);
  arrayBufferToBase64Mock.mockReturnValue('base64-content');
  isFileContentTypeAllowedMock.mockResolvedValue(true);

  appContainerMock.get.mockReset();
  appContainerMock.get.mockReturnValue({
    DOCUMENT_UPLOAD_ALLOWED_FILE_TYPES: [{ extension: '.txt', nameEn: 'Plain text file', nameFr: 'Fichier texte brut' }],
  });
});

describe('protected-documents-upload-helpers.server', () => {
  describe('validateDocumentContents', () => {
    it('should accept allowed content using only server configuration', async () => {
      const files = createFiles();
      await expect(validateDocumentContents(files)).resolves.toEqual({ success: true });
      expect(isFileContentTypeAllowedMock).toHaveBeenCalledWith({
        allowedExtensions: ['.txt'],
        file: files.first.file,
      });
      expect(appContainerMock.get).toHaveBeenCalledOnce();
      expect(appContainerMock.get).toHaveBeenCalledWith(TYPES.ServerConfig);
      expect(documentUploadServiceMock.scanDocument).not.toHaveBeenCalled();
    });

    it.each([
      { locale: 'en' as const, expectedTypeName: 'Plain text file' },
      { locale: 'fr' as const, expectedTypeName: 'Fichier texte brut' },
    ])('should reject mismatched content with the localized file type name for $locale', async ({ locale, expectedTypeName }) => {
      getLocaleMock.mockReturnValue(locale);
      isFileContentTypeAllowedMock.mockResolvedValue(false);

      const result = await validateDocumentContents(createFiles());

      expect(result).toMatchObject({
        success: false,
        errors: {
          properties: {
            files: {
              properties: {
                first: {
                  properties: {
                    file: {
                      errors: ['invalid file content'],
                    },
                  },
                },
              },
            },
          },
        },
      });
      expect(getFixedTMock).toHaveBeenCalledWith(locale, 'documents');
      expect(tMock).toHaveBeenCalledWith(expect.any(Function), {
        context: 'submit',
        filename: 'document.txt',
        fileTypeName: expectedTypeName,
        fileExtension: '.txt',
      });
      expect(documentUploadServiceMock.scanDocument).not.toHaveBeenCalled();
    });

    it('should reject an unconfigured extension with invalidFileType before checking file contents', async () => {
      const file = new File(['content'], 'document.exe', { type: 'application/octet-stream', lastModified: 1_000 });
      const files = {
        first: {
          file,
          fileBuffer: new TextEncoder().encode('content').buffer,
          fileHash: 'hash',
          documentType: 'receipt',
        },
      } satisfies DocumentUploadSchemaOutput['files'];

      const result = await validateDocumentContents(files);

      expect(result).toMatchObject({
        success: false,
        errors: {
          properties: {
            files: {
              properties: {
                first: {
                  properties: {
                    file: {
                      errors: ['invalid file type'],
                    },
                  },
                },
              },
            },
          },
        },
      });
      expect(isFileContentTypeAllowedMock).not.toHaveBeenCalled();
      expect(tMock).toHaveBeenCalledWith(expect.any(Function), {
        context: 'submit',
        filename: 'document.exe',
        extensions: '.txt',
      });
    });

    it('should translate unexpected content validation errors for affected files', async () => {
      isFileContentTypeAllowedMock.mockRejectedValue(new Error('content detection unavailable'));

      const result = await validateDocumentContents(createFiles());

      expect(result).toMatchObject({
        success: false,
        errors: {
          properties: {
            files: {
              properties: {
                first: {
                  properties: {
                    file: {
                      errors: ['content validation error'],
                    },
                  },
                },
              },
            },
          },
        },
      });
    });
  });

  describe('uploadDocuments', () => {
    beforeEach(() => {
      appContainerMock.get.mockReset();
      appContainerMock.get.mockReturnValue(documentUploadServiceMock);
    });

    it('should upload documents with applicant and user context', async () => {
      const uploadDate = Temporal.Instant.from('2026-10-27T17:00:00Z');
      vi.useFakeTimers({ now: uploadDate });
      documentUploadServiceMock.uploadDocument.mockResolvedValue({ status: 'success', documentFileName: 'document.txt' });

      await expect(uploadDocuments(createFiles())).resolves.toEqual({ success: true, uploadDates: { first: uploadDate.toString() } });
      expect(documentUploadServiceMock.uploadDocument).toHaveBeenCalledWith({
        clientNumber: 'client-123',
        evidentiaryDocumentTypeId: 'receipt',
        fileName: 'document.txt',
        binary: 'base64-content',
        uploadDate,
        lastModifiedDate: Temporal.Instant.fromEpochMilliseconds(1_000),
        userId: 'user-123',
      });
      expect(documentUploadServiceMock.uploadDocument).toHaveBeenCalledOnce();
      expect(documentUploadServiceMock.scanDocument).not.toHaveBeenCalled();
    });

    it('does not upload when the request has no authenticated user', async () => {
      getContextMock.mockReturnValue(new RouterContextProvider());

      await expect(uploadDocuments(createFiles())).rejects.toMatchObject({ errorCode: ErrorCodes.PLT_CTX_USER_UNAVAILABLE });
      expect(documentUploadServiceMock.uploadDocument).not.toHaveBeenCalled();
    });

    it('retains each file timestamp created before its upload call rather than the completion time', async () => {
      vi.useFakeTimers({ now: Temporal.Instant.from('2026-11-01T05:59:59Z') });
      documentUploadServiceMock.uploadDocument.mockImplementation(async () => {
        vi.advanceTimersByTime(1_000);
        return await Promise.resolve({ status: 'success', documentFileName: 'document.txt' });
      });
      const files = createFiles();

      const result = await uploadDocuments({ ...files, second: files.first });

      expect(result).toEqual({ success: true, uploadDates: { first: '2026-11-01T05:59:59Z', second: '2026-11-01T06:00:00Z' } });
      expect(documentUploadServiceMock.uploadDocument.mock.calls.map(([document]) => document.uploadDate.toString())).toEqual(['2026-11-01T05:59:59Z', '2026-11-01T06:00:00Z']);
      expect(Temporal.Now.instant().toString()).toBe('2026-11-01T06:00:01Z');
    });

    it('should return service upload errors for affected files', async () => {
      documentUploadServiceMock.uploadDocument.mockResolvedValue({ status: 'rejected', error: { errorCode: 'UPLOAD-1', errorMessage: 'Upload rejected' } });

      await expect(uploadDocuments(createFiles())).resolves.toMatchObject({
        success: false,
        errors: {
          properties: {
            files: {
              properties: {
                first: {
                  properties: {
                    file: {
                      errors: ['upload failed'],
                    },
                  },
                },
              },
            },
          },
        },
      });
    });

    it.each([
      ['EICAR_DETECTED', 'Threat detected'],
      ['400', 'Threat detected'],
      ['400', 'Missing mandatory field'],
      ['404', 'Document not found'],
      ['400', 'File not safe'],
    ])('should translate the rejected status without reclassifying code %s and message %s', async (errorCode, errorMessage) => {
      documentUploadServiceMock.uploadDocument.mockResolvedValue({ status: 'rejected', error: { errorCode, errorMessage } });

      await expect(uploadDocuments(createFiles())).resolves.toMatchObject({
        success: false,
        errors: { properties: { files: { properties: { first: { properties: { file: { errors: ['upload failed'] } } } } } } },
      });
    });

    it('should display the security-check message for an unsafe file', async () => {
      documentUploadServiceMock.uploadDocument.mockResolvedValue({ status: 'unsafe', error: { errorCode: '400', errorMessage: 'File not safe' } });

      await expect(uploadDocuments(createFiles())).resolves.toMatchObject({
        success: false,
        errors: { properties: { files: { properties: { first: { properties: { file: { errors: ['file not safe'] } } } } } } },
      });
      expect(tMock).toHaveBeenCalledWith(expect.any(Function), { filename: 'document.txt' });
    });

    it.each([new Error('internal upstream details'), 'internal upstream details', null, undefined])('should translate a technical error without exposing details: %s', async (error) => {
      documentUploadServiceMock.uploadDocument.mockResolvedValue({ status: 'error', error });

      await expect(uploadDocuments(createFiles())).resolves.toMatchObject({
        success: false,
        errors: { properties: { files: { properties: { first: { properties: { file: { errors: ['upload error'] } } } } } } },
      });
    });

    it('should keep successful files out of the error tree for mixed outcomes', async () => {
      vi.useFakeTimers({ now: Temporal.Instant.from('2026-11-01T06:30:00Z') });
      documentUploadServiceMock.uploadDocument
        .mockResolvedValueOnce({ status: 'success', documentFileName: 'document.txt' })
        .mockResolvedValueOnce({ status: 'rejected', error: { errorCode: 'REJECTED', errorMessage: 'Rejected' } })
        .mockResolvedValueOnce({ status: 'error', error: new Error('upload unavailable') })
        .mockResolvedValueOnce({ status: 'unsafe', error: { errorCode: '400', errorMessage: 'File not safe' } });

      const files = createFiles();
      await expect(uploadDocuments({ ...files, second: files.first, third: files.first, fourth: files.first })).resolves.toEqual({
        success: false,
        uploadDates: { first: '2026-11-01T06:30:00Z' },
        errors: {
          errors: [],
          properties: {
            files: {
              errors: [],
              properties: {
                second: { errors: [], properties: { file: { errors: ['upload failed'] } } },
                third: { errors: [], properties: { file: { errors: ['upload error'] } } },
                fourth: { errors: [], properties: { file: { errors: ['file not safe'] } } },
              },
            },
          },
        },
      });
      expect(documentUploadServiceMock.uploadDocument).toHaveBeenCalledTimes(4);
    });
  });
});

function createFiles() {
  const file = new File(['content'], 'document.txt', { type: 'text/plain', lastModified: 1_000 });
  return {
    first: {
      file,
      fileBuffer: new TextEncoder().encode('content').buffer,
      fileHash: 'hash',
      documentType: 'receipt',
    },
  } satisfies DocumentUploadSchemaOutput['files'];
}
