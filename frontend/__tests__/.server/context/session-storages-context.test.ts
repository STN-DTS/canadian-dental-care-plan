import { RouterContextProvider } from 'react-router';

import { ATTR_SESSION_ID } from '@opentelemetry/semantic-conventions/incubating';
import { Option } from 'effect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { TYPES } from '~/.server/constants/types-constant';
import { appContext } from '~/.server/context/app-context';
import type { AppContext } from '~/.server/context/app-context';
import { getSessionStorages } from '~/.server/context/session-storages-context';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { ATTR_CDCP_SESSION_KEY } from '~/.server/logging/log-attributes';
import { contextStorageMiddleware } from '~/.server/middlewares/context-storage';
import { SessionStorageConfig } from '~/.server/routes/data/session-storage-config';
import { DocumentUploadStorageKey, StatusStorageKey } from '~/.server/routes/data/session-storage-keys';
import { SessionStorageRegistry } from '~/.server/routes/data/session-storage-registry';
import { clearDocumentUploadState, loadDocumentUploadState, startDocumentUploadState, updateDocumentUploadState } from '~/.server/routes/helpers/document-upload-route-helpers';
import { loadStatusState, saveStatusState, startStatusState } from '~/.server/routes/helpers/status-route-helpers';
import { getEnv } from '~/.server/utils/env-utils';
import type { ServerEnv } from '~/.server/utils/env-utils';
import { deleteSingleton } from '~/.server/utils/instance-registry';
import type { Session } from '~/.server/web/session';
import { ErrorCodes } from '~/errors/error-codes';

vi.mock(import('~/.server/utils/env-utils'), () => ({ getEnv: vi.fn() }));

const env = {
  SESSION_STORAGE_TYPE: 'memory',
  SESSION_KEY_PREFIX: 'SESSION:',
  SESSION_EXPIRES_SECONDS: 60,
  SESSION_STORAGE_TTL_OFFSET_SECONDS: 10,
  SESSION_STORAGE_MEMORY_MAX_SIZE: 1000,
  SESSION_STORAGE_CACHE_TTL_SECONDS: 30,
  SESSION_STORAGE_CLIENT_APPLICATION_TTL_SECONDS: 30,
} as const;

function createRequestContext(id: string) {
  const session = mock<Session>({ id });
  const appContainer = mock<AppContext['appContainer']>();
  const registry = new SessionStorageRegistry(new SessionStorageConfig(getEnv()));
  appContainer.get.calledWith(TYPES.SessionStorageRegistry).mockReturnValue(registry);
  const context = new RouterContextProvider();
  context.set(appContext, { appContainer, session });
  return { context, session };
}

beforeEach(() => {
  deleteSingleton('sessionStore');
  deleteSingleton('stores');
  vi.mocked(getEnv).mockReturnValue(mock<ServerEnv>(env));
});

afterEach(() => {
  deleteSingleton('sessionStore');
  deleteSingleton('stores');
});

describe('getSessionStorages', () => {
  it('caches views per explicit context without sharing session data', async () => {
    const first = createRequestContext('first-session');
    const second = createRequestContext('second-session');
    const firstStorages = getSessionStorages(first.context);
    const secondStorages = getSessionStorages(second.context);
    const state = { id: 'flow', statusCheckResult: { statusId: 'first' } };
    const statusKey = new StatusStorageKey({ flowId: 'flow' });

    expect(getSessionStorages(first.context)).toBe(firstStorages);
    expect(secondStorages).not.toBe(firstStorages);
    await firstStorages.status.set(statusKey, state);
    await expect(secondStorages.status.find(statusKey)).resolves.toEqual(Option.none());
    await expect(firstStorages.status.find(statusKey)).resolves.toEqual(Option.some(state));
  });

  it('uses the current session ID when cached views survive session regeneration', async () => {
    const { context, session } = createRequestContext('first-session');
    const storages = getSessionStorages(context);
    const status = storages.status;
    const state = { id: 'flow', statusCheckResult: { statusId: 'first' } };
    const statusKey = new StatusStorageKey({ flowId: 'flow' });

    await status.set(statusKey, state);
    session.id = 'second-session';

    expect(getSessionStorages(context)).toBe(storages);
    expect(storages.sessionId).toBe('second-session');
    expect(status.sessionId).toBe('second-session');
    await expect(status.find(statusKey)).resolves.toEqual(Option.none());

    await status.set(statusKey, { id: 'flow', statusCheckResult: { statusId: 'second' } });
    session.id = 'first-session';
    await expect(status.find(statusKey)).resolves.toEqual(Option.some(state));
  });

  it('resolves isolated storage for concurrent requests in route helpers', async () => {
    const flowId = '00000000-0000-4000-8000-000000000000';
    const params = { lang: 'en' };
    const requests = [createRequestContext('first-session'), createRequestContext('second-session')];
    const url = new URL('https://localhost/en/status');

    await Promise.all(
      requests.map(
        async ({ context, session }) =>
          await contextStorageMiddleware({ context, params: {}, request: new Request(url), url, pattern: '' }, async () => {
            const storages = getSessionStorages();
            await startStatusState({ id: flowId });
            await saveStatusState({ id: flowId, params, state: { statusCheckResult: { statusId: session.id } } });

            expect(getSessionStorages()).toBe(storages);
            await expect(loadStatusState({ id: flowId, params })).resolves.toEqual({ id: flowId, statusCheckResult: { statusId: session.id } });
            return new Response();
          }),
      ),
    );
  });

  it('keeps concurrent document upload flows isolated and clears only the current session', async () => {
    const flowId = '00000000-0000-4000-8000-000000000000';
    const params = { lang: 'en' };
    const requests = [createRequestContext('first-session'), createRequestContext('second-session')] as const;
    const url = new URL('https://localhost/en/protected/documents/upload');

    await Promise.all(
      requests.map(
        async ({ context, session }) =>
          await contextStorageMiddleware({ context, params: {}, request: new Request(url), url, pattern: '' }, async () => {
            const documents = [{ id: 'document', fileName: `${session.id}.pdf`, fileSize: 1, documentType: 'receipt', status: 'uploaded' as const }];
            await startDocumentUploadState({ id: flowId });
            await updateDocumentUploadState({ id: flowId, params, state: { documents } });
            await expect(loadDocumentUploadState({ id: flowId, params })).resolves.toMatchObject({ documents, status: 'partial-upload' });
            return new Response();
          }),
      ),
    );

    const [first, second] = requests;
    await contextStorageMiddleware({ context: first.context, params: {}, request: new Request(url), url, pattern: '' }, async () => {
      await clearDocumentUploadState({ id: flowId, params });
      return new Response();
    });

    await expect(getSessionStorages(first.context).documentUpload.find(new DocumentUploadStorageKey({ flowId }))).resolves.toEqual(Option.none());
    await expect(getSessionStorages(second.context).documentUpload.find(new DocumentUploadStorageKey({ flowId }))).resolves.toMatchObject({
      _tag: 'Some',
      value: { documents: [{ fileName: 'second-session.pdf' }] },
    });
  });

  it('uses the regenerated request session for document storage and diagnostics', async () => {
    const flowId = '00000000-0000-4000-8000-000000000000';
    const params = { lang: 'en' };
    const { context, session } = createRequestContext('first-session');
    const url = new URL('https://localhost/en/protected/documents/upload');
    const logger = mock<Logger>();
    const loggerFactory = vi.mocked(createLogger);
    const originalImplementation = loggerFactory.getMockImplementation();
    loggerFactory.mockReturnValue(logger);

    try {
      await contextStorageMiddleware({ context, params: {}, request: new Request(url), url, pattern: '' }, async () => {
        await startDocumentUploadState({ id: flowId });
        const documents = [{ id: 'document', fileName: 'first.pdf', fileSize: 1, documentType: 'receipt', status: 'uploaded' as const }];
        await updateDocumentUploadState({ id: flowId, params, state: { documents } });

        session.id = 'second-session';
        await startDocumentUploadState({ id: flowId });
        await expect(loadDocumentUploadState({ id: flowId, params })).resolves.toMatchObject({ documents: [] });

        session.id = 'first-session';
        await expect(loadDocumentUploadState({ id: flowId, params })).resolves.toMatchObject({ documents });
        return new Response();
      });

      expect(logger.debug).toHaveBeenCalledWith('Document upload session state started', { [ATTR_CDCP_SESSION_KEY]: flowId, [ATTR_SESSION_ID]: 'first-session' });
      expect(logger.debug).toHaveBeenCalledWith('Document upload session state started', { [ATTR_CDCP_SESSION_KEY]: flowId, [ATTR_SESSION_ID]: 'second-session' });
    } finally {
      if (originalImplementation) {
        loggerFactory.mockImplementation(originalImplementation);
      } else {
        loggerFactory.mockReset();
      }
    }
  });

  it('fails outside a request when no context is supplied', () => {
    expect(() => getSessionStorages()).toThrow(expect.objectContaining({ errorCode: ErrorCodes.PLT_CTX_REQUEST_STORE_UNAVAILABLE }));
  });
});
