import { createContext } from 'react-router';
import type { RouterContextProvider } from 'react-router';

import type { LetterDto } from '~/.server/domain/dtos';
import { getContext } from '~/.server/middlewares/context-storage';
import { throwAppError } from '~/.server/utils/error-utils';
import { ErrorCodes } from '~/errors/error-codes';

/**
 * Read-only list of filtered letters stored in React Router context for the active request.
 */
type LettersContext = ReadonlyArray<LetterDto>;

/**
 * React Router context holding the current applicant's filtered letters.
 *
 * Populated by `lettersMiddleware` from session storage (or fetched and cached on a miss)
 * so child routes under `/protected/letters` can read the list without re-fetching.
 */
export const lettersContext = createContext<LettersContext | null>(null);

/**
 * Retrieves the current applicant's filtered letters from React Router context.
 *
 * @param context - Optional router context provider. Defaults to the current request context.
 * @returns Filtered list of letters for the current applicant.
 * @throws {AppError} With `PLT_CTX_LETTERS_UNAVAILABLE` when `lettersContext` has not been populated.
 */
export function getLetters(context?: Readonly<RouterContextProvider>): LettersContext {
  const ctx = context ?? getContext();
  const letters = ctx.get(lettersContext);

  if (!letters) {
    throwAppError('Letters context is not available. Ensure that letters have been set in the context.', ErrorCodes.PLT_CTX_LETTERS_UNAVAILABLE);
  }

  return letters;
}
