import { Outlet, redirect } from 'react-router';

import { Option } from 'effect';

import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import { getApplicant } from '~/.server/context/applicant-context';
import { getSessionStorages } from '~/.server/context/session-storages-context';
import type { AppealUploadEligibilityDto } from '~/.server/domain/dtos';
import { AppealUploadEligibilityStorageKey } from '~/.server/routes/data/session-storage-keys';
import { transformAdobeAnalyticsUrl } from '~/route-helpers/adobe-analytics-route-helpers';
import { getPathById } from '~/utils/route-utils';
import type { RouteHandleData } from '~/utils/route-utils';

import type { Route } from './+types/upload-layout';

export const handle = {
  transformAdobeAnalyticsUrl,
} as const satisfies RouteHandleData;

/**
 * Loads appeal upload eligibility for a client number, reading from
 * session-scoped `APPEAL_UPLOAD_ELIGIBILITY` storage first (hashed
 * automatically by the storage adapter). On a cache miss, fetches from
 * `AppealUploadEligibilityService` and stores the result (or `null` when
 * absent) in session storage for the current session.
 *
 * @param context - The active React Router request context.
 * @param clientNumber - The client number to check eligibility for.
 * @returns `Some` containing the eligibility DTO, or `None` if no matching client exists.
 */
async function getAppealUploadEligibility(context: Parameters<Route.MiddlewareFunction>[0]['context'], clientNumber: string): Promise<Option.Option<AppealUploadEligibilityDto>> {
  const key = new AppealUploadEligibilityStorageKey({ clientNumber });
  const appealUploadEligibilityStorage = getSessionStorages(context).appealUploadEligibility;
  const cachedEligibility = await appealUploadEligibilityStorage.find(key);

  if (Option.isSome(cachedEligibility)) {
    return Option.fromNullOr(cachedEligibility.value);
  }

  const { appContainer } = context.get(appContext);
  const appealUploadEligibility = await appContainer.get(TYPES.AppealUploadEligibilityService).findAppealUploadEligibility(clientNumber);
  await appealUploadEligibilityStorage.set(key, Option.getOrNull(appealUploadEligibility));
  return appealUploadEligibility;
}

/**
 * Middleware that permits access to the document upload route only for eligible applicants.
 *
 * Applicants must have at least one application paused due to a T4 mismatch. Ineligible
 * applicants are redirected to the not-required page.
 */
const appealUploadEligibilityMiddleware: Route.MiddlewareFunction = async ({ context, params }) => {
  const applicant = getApplicant(context);
  const appealUploadEligibility = await getAppealUploadEligibility(context, applicant.clientNumber);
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
