import type { MiddlewareFunction } from 'react-router';

import { Option } from 'effect';

import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import { getApplicant } from '~/.server/context/applicant-context';
import { getSessionStorages } from '~/.server/context/session-storages-context';

import { lettersContext } from './letters-context.server';

/**
 * Resolves the current applicant's filtered letters into React Router context.
 *
 * Reads from the session-scoped `LETTERS` storage first. On a cache miss, fetches the
 * applicant's letters and allowed letter types in parallel, filters out unsupported types,
 * and persists the filtered list in session storage before continuing.
 *
 * Must run after `applicantMiddleware` so `getApplicant(context)` is available.
 *
 * @param args - React Router middleware arguments providing the request context.
 * @param next - Invokes downstream middleware and the matched route loader or action.
 * @returns The downstream response after populating `lettersContext`.
 */
export const lettersMiddleware: MiddlewareFunction<Response> = async ({ context }, next) => {
  const lettersStorage = getSessionStorages(context).letters;
  const cachedLetters = await lettersStorage.find();
  let letters = Option.getOrUndefined(cachedLetters);

  if (!letters) {
    const { appContainer } = context.get(appContext);
    const applicant = getApplicant(context);
    const [allLetters, letterTypes] = await Promise.all([appContainer.get(TYPES.LetterService).findLettersByClientId({ clientId: applicant.clientNumber, sortOrder: 'desc' }), appContainer.get(TYPES.LetterTypeService).listLetterTypes()]);
    letters = allLetters.filter(({ letterTypeId }) => letterTypes.some(({ id }) => letterTypeId === id));
    await lettersStorage.set(letters);
  }

  context.set(lettersContext, letters);
  return await next();
};
