import { Outlet, redirect } from 'react-router';

import { Option } from 'effect';

import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import { getApplicant } from '~/.server/context/applicant-context';
import { getSessionStorages } from '~/.server/context/session-storages-context';
import { getPathById } from '~/utils/route-utils';

import type { Route } from './+types/upload-layout';

/**
 * Middleware that permits access to the document upload route only for eligible applicants.
 *
 * Applicants must have at least one application paused due to a T4 mismatch. Ineligible
 * applicants are redirected to the not-required page.
 */
const appealUploadEligibilityMiddleware: Route.MiddlewareFunction = async ({ context, params }) => {
  const appealUploadEligibilityStorage = getSessionStorages(context).appealUploadEligibility;
  const cachedEligibility = await appealUploadEligibilityStorage.find();

  let appealUploadEligibility = Option.isSome(cachedEligibility) ? Option.fromNullOr(cachedEligibility.value) : undefined;

  if (!appealUploadEligibility) {
    const { appContainer } = context.get(appContext);
    const applicant = getApplicant(context);
    const appealUploadEligibilityService = appContainer.get(TYPES.AppealUploadEligibilityService);
    appealUploadEligibility = await appealUploadEligibilityService.findAppealUploadEligibility(applicant.clientNumber);
    await appealUploadEligibilityStorage.set(Option.getOrNull(appealUploadEligibility));
  }

  const canUploadAppealDocuments = Option.match(appealUploadEligibility, {
    onNone: () => false,
    onSome: (eligibility) => eligibility.canUploadAppealDocuments,
  });

  if (!canUploadAppealDocuments) {
    throw redirect(getPathById('protected/documents/not-required', params));
  }
};

export const middleware: Route.MiddlewareFunction[] = [appealUploadEligibilityMiddleware];

export default function UploadLayout() {
  return <Outlet />;
}
