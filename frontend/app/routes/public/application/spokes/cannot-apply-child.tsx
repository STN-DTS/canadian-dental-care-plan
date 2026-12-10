import { redirect, useFetcher } from 'react-router';

import { invariant } from '@dts-stn/invariant';
import { useTranslation } from 'react-i18next';

import { getAgeCategoryFromDateString } from '~/.server/routes/helpers/base-application-route-helpers';
import { clearPublicApplicationState, getPublicApplicationState, getSingleChildState } from '~/.server/routes/helpers/public-application-route-helpers';
import { getCoveragePeriodFromTaxYear } from '~/.server/utils/coverage-utils';
import { getFixedT, getLocale } from '~/.server/utils/locale-utils';
import { AppPageTitle } from '~/components/app-page-title';
import { ButtonLink } from '~/components/buttons';
import { CsrfTokenInput } from '~/components/csrf-token-input';
import { LoadingButton } from '~/components/loading-button';
import { useFetcherSubmissionState } from '~/hooks';
import { pageIds } from '~/page-ids';
import { toLocaleDateString } from '~/utils/date-utils';
import { mergeMeta } from '~/utils/meta-utils';
import type { RouteHandleData } from '~/utils/route-utils';
import { getTitleMetaTags } from '~/utils/seo-utils';

import type { Route } from './+types/cannot-apply-child';

export const handle = {
  pageIdentifier: pageIds.public.application.spokes.cannotApplyChild,
} as const satisfies RouteHandleData;

export const meta: Route.MetaFunction = mergeMeta(({ loaderData }) => getTitleMetaTags(loaderData.meta.title));

export async function loader({ params, url }: Route.LoaderArgs) {
  const state = await getPublicApplicationState({ params });
  const childState = await getSingleChildState({ params });
  const locale = getLocale(url);
  const t = await getFixedT(url, ['applicationSpokes', 'gcweb']);

  const meta = {
    title: t(($) => $.meta.title.template, { ns: 'gcweb', title: t(($) => $.children.cannotApplyChild.pageTitle) }),
  };

  invariant(childState.information?.dateOfBirth, 'Child date of birth must be defined');
  const ageCategory = getAgeCategoryFromDateString(childState.information.dateOfBirth);

  // Determines which message to display:
  // - If the applicant is currently a child or youth, show content indicating they will turn 18 by the end of the current coverage.
  // - Otherwise, show content indicating they are not eligible to apply because they are an adult.
  const isChildrenOrYouth = ageCategory === 'children' || ageCategory === 'youth';

  const coveragePeriod = getCoveragePeriodFromTaxYear(state.applicationYear.taxYear);
  const localizedStartDate = toLocaleDateString(coveragePeriod.startDate, locale);
  const cutoffDate = locale === 'fr' ? localizedStartDate.replace(/^1 /, '1er ') : localizedStartDate;

  return { isChildrenOrYouth, cutoffDate, meta };
}

export async function action({ params, url }: Route.ActionArgs) {
  const t = await getFixedT(url, 'applicationSpokes');

  await clearPublicApplicationState({ params });

  return redirect(t(($) => $.children.cannotApplyChild.exitBtnLink));
}

export default function ApplyForYourself({ loaderData, params }: Route.ComponentProps) {
  const { isChildrenOrYouth, cutoffDate } = loaderData;
  const { t } = useTranslation('applicationSpokes');

  const fetcher = useFetcher<typeof action>();
  const { isSubmitting } = useFetcherSubmissionState(fetcher);

  return (
    <>
      <AppPageTitle>{t(($) => $.children.cannotApplyChild.pageTitle)}</AppPageTitle>
      <div className="max-w-prose">
        <div className="mb-6 space-y-4">
          <p>
            {isChildrenOrYouth //
              ? t(($) => $.children.cannotApplyChild.ineligibleToApply.cutoffApplication, { cutoffDate })
              : t(($) => $.children.cannotApplyChild.ineligibleToApply.adultApplication)}
          </p>
          <p>{t(($) => $.children.cannotApplyChild.eligibilityInfo)}</p>
        </div>
        <fetcher.Form method="post" noValidate className="flex flex-wrap items-center gap-3">
          <CsrfTokenInput />
          <ButtonLink
            id="back-button"
            variant="secondary"
            routeId="public/application/$id/children/$childId/information"
            params={params}
            disabled={isSubmitting}
            data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Spoke:Back - Child apply for yourself click"
          >
            {t(($) => $.children.cannotApplyChild.backBtn)}
          </ButtonLink>
          <LoadingButton type="submit" variant="primary" id="proceed-button" loading={isSubmitting} data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Spoke:Exit - Child apply for yourself click">
            {t(($) => $.children.cannotApplyChild.exitBtn)}
          </LoadingButton>
        </fetcher.Form>
      </div>
    </>
  );
}
