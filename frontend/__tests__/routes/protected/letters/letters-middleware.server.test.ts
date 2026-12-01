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
import type { ApplicantDto, LetterDto } from '~/.server/domain/dtos';
import type { LetterService, LetterTypeService } from '~/.server/domain/services';
import { getSessionStorage } from '~/.server/routes/data/session-storage';
import type { SessionStorages } from '~/.server/routes/data/session-storage-registry';
import type { Session } from '~/.server/web/session';
import { ErrorCodes } from '~/errors/error-codes';
import { getLetters, lettersContext } from '~/routes/protected/letters/letters-context.server';
import { lettersMiddleware } from '~/routes/protected/letters/letters-middleware.server';

vi.mock(import('~/.server/routes/data/session-storage'));

describe('lettersMiddleware', () => {
  const session = mock<Session>({ id: 'session-1' });
  const appContainer = mock<AppContainerProvider>();
  const letterService = mock<LetterService>();
  const letterTypeService = mock<LetterTypeService>();
  const applicant = { clientNumber: 'client-123' } as ApplicantDto;
  const letter: LetterDto = { id: 'letter-1', letterTypeId: 'type-1', date: '2026-07-01' };

  let lettersStorage: MockProxy<SessionStorages['letters']>;

  beforeEach(() => {
    vi.clearAllMocks();
    lettersStorage = mock<SessionStorages['letters']>();
    lettersStorage.set.mockResolvedValue();
    vi.mocked(getSessionStorage).mockReturnValue(mock<SessionStorages>({ letters: lettersStorage }));
    appContainer.get.calledWith(TYPES.LetterService).mockReturnValue(letterService);
    appContainer.get.calledWith(TYPES.LetterTypeService).mockReturnValue(letterTypeService);
    letterTypeService.listLetterTypes.mockResolvedValue([{ id: 'type-1', nameEn: 'Notice', nameFr: 'Avis' }]);
  });

  function createMiddlewareArgs(): Parameters<typeof lettersMiddleware>[0] {
    const context = new RouterContextProvider();
    const url = new URL('https://localhost:3000/en/protected/letters');
    context.set(appContext, { appContainer, session });
    context.set(applicantContext, applicant);

    return {
      context,
      params: { lang: 'en' },
      request: new Request(url),
      url,
      pattern: '/:lang/protected/letters',
    };
  }

  it('sets cached letters in context without fetching on a session cache hit', async () => {
    lettersStorage.find.mockResolvedValue(Option.some([letter]));
    const args = createMiddlewareArgs();
    const response = new Response(null, { status: 204 });
    const next = vi.fn(async () => {
      expect(getLetters(args.context)).toEqual([letter]);
      return await Promise.resolve(response);
    });

    const result = await lettersMiddleware(args, next);

    expect(letterService.findLettersByClientId).not.toHaveBeenCalled();
    expect(letterTypeService.listLetterTypes).not.toHaveBeenCalled();
    expect(lettersStorage.set).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledOnce();
    expect(result).toBe(response);
  });

  it('fetches, filters, and caches letters in session storage on a miss', async () => {
    lettersStorage.find.mockResolvedValue(Option.none());
    letterService.findLettersByClientId.mockResolvedValue([letter, { id: 'ignored', letterTypeId: 'unknown', date: '2026-07-01' }]);
    const args = createMiddlewareArgs();
    const response = new Response(null, { status: 204 });
    const next = vi.fn(async () => {
      expect(args.context.get(lettersContext)).toEqual([letter]);
      return await Promise.resolve(response);
    });

    const result = await lettersMiddleware(args, next);

    expect(letterService.findLettersByClientId).toHaveBeenCalledExactlyOnceWith({ clientId: 'client-123', sortOrder: 'desc' });
    expect(lettersStorage.set).toHaveBeenCalledExactlyOnceWith([letter]);
    expect(getSessionStorage).toHaveBeenCalledExactlyOnceWith(session);
    expect(next).toHaveBeenCalledOnce();
    expect(result).toBe(response);
  });

  it('propagates fetch failure without writing to session storage or continuing', async () => {
    const error = new Error('CCT unavailable');
    lettersStorage.find.mockResolvedValue(Option.none());
    letterService.findLettersByClientId.mockRejectedValue(error);
    const next = vi.fn();

    await expect(lettersMiddleware(createMiddlewareArgs(), next)).rejects.toBe(error);

    expect(lettersStorage.set).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  });

  it('throws PLT_CTX_LETTERS_UNAVAILABLE when getLetters is called before context is populated', () => {
    const context = new RouterContextProvider();

    expect(() => getLetters(context)).toThrowError(expect.objectContaining({ errorCode: ErrorCodes.PLT_CTX_LETTERS_UNAVAILABLE }));
  });
});
