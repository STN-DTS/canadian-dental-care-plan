// @vitest-environment node

import { RouterContextProvider } from 'react-router';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { AuditService } from '~/.server/audit/audit-service';
import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import type { AppContext } from '~/.server/context/app-context';
import type { LetterDto } from '~/.server/domain/dtos';
import type { LetterService, LetterTypeService } from '~/.server/domain/services';
import { getLocale } from '~/.server/utils/locale-utils';
import type { Session } from '~/.server/web/session';
import { loader } from '~/routes/protected/letters/$id.download';
import { lettersContext } from '~/routes/protected/letters/letters-context.server';

vi.mock(import('~/.server/utils/locale-utils'));

describe('protected/letters/$id.download loader', () => {
  const session = mock<Session>({ id: 'session-a' });
  const appContainer = mock<AppContext['appContainer']>();
  const letterService = mock<LetterService>();
  const letterTypeService = mock<LetterTypeService>();
  const auditService = mock<AuditService>();
  const letter: LetterDto = { id: 'letter-1', letterTypeId: 'type-1', date: '2026-07-01' };

  function createArgs(id = 'letter-1', letters: ReadonlyArray<LetterDto> = [letter]): Parameters<typeof loader>[0] {
    const context = new RouterContextProvider();
    context.set(appContext, { appContainer, session });
    context.set(lettersContext, letters);
    const url = new URL(`https://example.test/en/protected/letters/${id}/download`);
    return { context, params: { id, lang: 'en' }, url, request: new Request(url), pattern: '/:lang/protected/letters/:id/download' };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getLocale).mockReturnValue('en');
    appContainer.get.calledWith(TYPES.LetterService).mockReturnValue(letterService);
    appContainer.get.calledWith(TYPES.LetterTypeService).mockReturnValue(letterTypeService);
    appContainer.get.calledWith(TYPES.AuditService).mockReturnValue(auditService);
    letterTypeService.getLocalizedLetterTypeById.mockResolvedValue({ id: 'type-1', name: 'Notice' });
    letterService.getPdfByLetterId.mockResolvedValue(Buffer.from('%PDF-1.4').toString('base64'));
  });

  it('serves the PDF from letters in context without refetching the list', async () => {
    const response = await loader(createArgs('letter-1'));

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('application/pdf');
    expect(letterService.findLettersByClientId).not.toHaveBeenCalled();
  });

  it('throws 404 when the requested letter is not in context', async () => {
    await expect(loader(createArgs('other-letter'))).rejects.toMatchObject({ init: { status: 404 } });
    expect(letterService.getPdfByLetterId).not.toHaveBeenCalled();
  });
});
