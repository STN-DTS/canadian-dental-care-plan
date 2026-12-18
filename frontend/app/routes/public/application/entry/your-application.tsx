import { faCirclePlus, faPenToSquare } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';

import { getTypeOfApplicationSectionCompletionResult, isNewOrReturningMemberSectionCompleted, isPersonalInformationSectionCompleted } from '~/.server/routes/helpers/public-application-entry-section-checks';
import type { ApplicationFlow } from '~/.server/routes/helpers/public-application-route-helpers';
import { getContextualAgeCategoryFromDate, getInitialApplicationFlowUrl, getPublicApplicationState, shouldSkipNewOrReturningMember } from '~/.server/routes/helpers/public-application-route-helpers';
import { getFixedT, getLocale } from '~/.server/utils/locale-utils';
import { AppPageTitle } from '~/components/app-page-title';
import { ButtonLink } from '~/components/buttons';
import { CardAction, CardContent, CardFooter, CardHeader, CardTitle } from '~/components/card';
import { ContextualAlert } from '~/components/contextual-alert';
import { DefinitionList, DefinitionListItem } from '~/components/definition-list';
import { ErrorSummary } from '~/components/error-summary';
import { ErrorSummaryProvider } from '~/components/error-summary-provider';
import { HubNextButton, HubSectionCard, HubSectionError } from '~/components/hub-section-card';
import { NavigationButtonLink } from '~/components/navigation-buttons';
import { StatusTag } from '~/components/status-tag';
import { useHubNavigationValidation, useSectionsStatus } from '~/hooks';
import { pageIds } from '~/page-ids';
import { formatClientNumber } from '~/utils/application-code-utils';
import { parseDateString, toLocaleDateString } from '~/utils/date-utils';
import { mergeMeta } from '~/utils/meta-utils';
import type { RouteHandleData } from '~/utils/route-utils';
import { getTitleMetaTags } from '~/utils/seo-utils';
import { formatSin } from '~/utils/sin-utils';
import { cn } from '~/utils/tw-utils';

import type { Route } from './+types/your-application';

const APPLICANT_TYPE = { adult: 'adult', family: 'family', children: 'children' } as const;

export const handle = {
  pageIdentifier: pageIds.public.application.typeOfApplication,
} as const satisfies RouteHandleData;

export const meta: Route.MetaFunction = mergeMeta(({ loaderData }) => getTitleMetaTags(loaderData.meta.title));

export async function loader({ context, params, url }: Route.LoaderArgs) {
  const state = await getPublicApplicationState({ params });
  const t = await getFixedT(url, ['application', 'gcweb']);
  const meta = {
    title: t(($) => $.meta.title.template, { ns: 'gcweb', title: t(($) => $.yourApplication.pageTitle) }),
  };

  const applicationFlow: ApplicationFlow = state.applicantInformation && state.typeOfApplication ? `${state.context}-${state.typeOfApplication}` : 'entry';
  const nextRouteId = getInitialApplicationFlowUrl(applicationFlow, params);
  const typeOfApplicationSectionCompletionResult = getTypeOfApplicationSectionCompletionResult(state);

  const ageCategory = state.applicantInformation?.dateOfBirth ? getContextualAgeCategoryFromDate(state.applicantInformation.dateOfBirth, state.applicationYear) : undefined;
  const shouldSkipNewOrReturningMemberStep = shouldSkipNewOrReturningMember(state);
  const showNewOrReturningMemberSection = !shouldSkipNewOrReturningMemberStep;

  return {
    defaultState: {
      context: state.context,
      typeOfApplication: state.typeOfApplication,
      personalInformation: state.applicantInformation,
      livingIndependently: ageCategory === 'youth' ? state.livingIndependently : undefined,
      newOrReturningMember: state.newOrReturningMember,
    },
    isRenewalContext: state.context === 'renewal',
    nextRouteId,
    showNewOrReturningMemberSection,
    typeOfApplicationSectionCompletionResult,
    sections: {
      typeOfApplication: { completed: typeOfApplicationSectionCompletionResult === 'COMPLETED' },
      personalInformation: { completed: isPersonalInformationSectionCompleted(state) },
      ...(shouldSkipNewOrReturningMemberStep ? {} : { newOrReturningMember: { completed: isNewOrReturningMemberSectionCompleted(state) } }),
    },
    meta,
    locale: getLocale(url),
  };
}

export default function TypeOfApplication({ loaderData, params }: Route.ComponentProps) {
  const { defaultState, isRenewalContext, nextRouteId, sections, showNewOrReturningMemberSection, typeOfApplicationSectionCompletionResult, locale } = loaderData;
  const { t } = useTranslation('application');

  function getTypeOfApplication(typeOfApplication: string) {
    switch (typeOfApplication) {
      case APPLICANT_TYPE.adult: {
        return t(($) => $.yourApplication.typeApplicationPersonal);
      }

      case APPLICANT_TYPE.family: {
        return t(($) => $.yourApplication.typeApplicationFamily);
      }

      case APPLICANT_TYPE.children: {
        return t(($) => $.yourApplication.typeApplicationChildren);
      }

      default: {
        return '';
      }
    }
  }

  const formattedDate = defaultState.personalInformation ? toLocaleDateString(parseDateString(defaultState.personalInformation.dateOfBirth), locale) : undefined;

  const { completedSectionsLabel, allSectionsCompleted } = useSectionsStatus(sections);
  const { validationAttempt, showErrors, triggerValidation } = useHubNavigationValidation(allSectionsCompleted);
  const isTypeOfApplicationTypeMismatched = typeOfApplicationSectionCompletionResult === 'TYPE-MISMATCHED';

  return (
    <ErrorSummaryProvider actionData={validationAttempt} analyticsArea="CDCP Online Application">
      <AppPageTitle>{t(($) => $.yourApplication.pageTitle)}</AppPageTitle>
      <div className="max-w-prose space-y-8">
        <ErrorSummary />
        <div className="space-y-4">
          <p>{t(($) => $.completeAllSections, { ns: 'application' })}</p>
          <p>{completedSectionsLabel}</p>
        </div>
        <HubSectionCard id="type-of-application-section" hasError={showErrors && !sections.typeOfApplication.completed} className={cn(isTypeOfApplicationTypeMismatched && 'border-red-600')}>
          {showErrors && !sections.typeOfApplication.completed && <HubSectionError cardId="type-of-application-section" sectionTitle={t(($) => $.yourApplication.typeApplicationHeading)} />}
          <CardHeader>
            <CardTitle asChild>
              <h2>{t(($) => $.yourApplication.typeApplicationHeading)}</h2>
            </CardTitle>
            <CardAction>
              {isTypeOfApplicationTypeMismatched && <StatusTag status="error" />}
              {sections.typeOfApplication.completed && <StatusTag status="complete" />}
            </CardAction>
          </CardHeader>
          <CardContent className="space-y-6">
            {defaultState.typeOfApplication === undefined ? (
              <p>{t(($) => $.yourApplication.typeApplicationDescription)}</p>
            ) : (
              <DefinitionList layout="single-column">
                <DefinitionListItem term={t(($) => $.yourApplication.typeApplicationLegend)}>{getTypeOfApplication(defaultState.typeOfApplication)}</DefinitionListItem>
              </DefinitionList>
            )}
            {isTypeOfApplicationTypeMismatched && (
              <ContextualAlert type="danger" role="region" aria-live="polite">
                <p>{t(($) => $.yourApplication.typeApplicationMismatch)}</p>
              </ContextualAlert>
            )}
          </CardContent>
          <CardFooter className={cn('border-t', isTypeOfApplicationTypeMismatched ? 'bg-red-100' : 'mx-6 px-0')}>
            <ButtonLink
              id="type-of-application-edit-button"
              variant="link"
              className={cn('p-0', isTypeOfApplicationTypeMismatched && 'text-red-700 hover:text-red-800 focus:text-red-800')}
              routeId="public/application/$id/type-application"
              params={params}
              startIcon={defaultState.typeOfApplication ? faPenToSquare : faCirclePlus}
              size="lg"
              data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Entry:Edit type of application click"
            >
              {defaultState.typeOfApplication === undefined ? t(($) => $.yourApplication.addTypeApplication) : t(($) => $.yourApplication.editTypeApplication)}
            </ButtonLink>
          </CardFooter>
        </HubSectionCard>
        <HubSectionCard id="personal-information-section" hasError={showErrors && !sections.personalInformation.completed}>
          {showErrors && !sections.personalInformation.completed && <HubSectionError cardId="personal-information-section" sectionTitle={t(($) => $.yourApplication.personalInfoHeading)} />}
          <CardHeader>
            <CardTitle asChild>
              <h2>{t(($) => $.yourApplication.personalInfoHeading)}</h2>
            </CardTitle>
            <CardAction>{sections.personalInformation.completed && <StatusTag status="complete" />}</CardAction>
          </CardHeader>
          <CardContent>
            {defaultState.personalInformation === undefined ? (
              <p>{t(($) => $.yourApplication.personalInfoDescription[defaultState.context])}</p>
            ) : (
              <DefinitionList layout="single-column">
                {defaultState.personalInformation.memberId && <DefinitionListItem term={t(($) => $.yourApplication.memberId)}>{formatClientNumber(defaultState.personalInformation.memberId)}</DefinitionListItem>}
                <DefinitionListItem term={t(($) => $.yourApplication.fullName)}>{`${defaultState.personalInformation.firstName} ${defaultState.personalInformation.lastName}`}</DefinitionListItem>
                <DefinitionListItem term={t(($) => $.yourApplication.dateOfBirth)}>{formattedDate}</DefinitionListItem>
                <DefinitionListItem term={t(($) => $.yourApplication.sin)}>{formatSin(defaultState.personalInformation.socialInsuranceNumber)}</DefinitionListItem>
                {defaultState.livingIndependently !== undefined && (
                  <DefinitionListItem term={t(($) => $.yourApplication.livingIndependently)}>{defaultState.livingIndependently ? t(($) => $.yourApplication.livingIndependentlyYes) : t(($) => $.yourApplication.livingIndependentlyNo)}</DefinitionListItem>
                )}
              </DefinitionList>
            )}
          </CardContent>
          {isRenewalContext && !sections.personalInformation.completed && (
            <CardFooter className="mx-6 border-t px-0">
              <ButtonLink
                id="personal-information-edit-button"
                variant="link"
                className="p-0"
                routeId="public/application/$id/personal-information"
                params={params}
                startIcon={faCirclePlus}
                size="lg"
                data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Entry:Edit personal information click"
              >
                {t(($) => $.yourApplication.addPersonalInformation)}
              </ButtonLink>
            </CardFooter>
          )}
          {!isRenewalContext && (
            <CardFooter className="mx-6 border-t px-0">
              <ButtonLink
                id="personal-information-edit-button"
                variant="link"
                className="p-0"
                routeId="public/application/$id/personal-information"
                params={params}
                startIcon={defaultState.typeOfApplication ? faPenToSquare : faCirclePlus}
                size="lg"
                data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Entry:Edit personal information click"
              >
                {defaultState.personalInformation === undefined ? t(($) => $.yourApplication.addPersonalInformation) : t(($) => $.yourApplication.editPersonalInformation)}
              </ButtonLink>
            </CardFooter>
          )}
        </HubSectionCard>
        {showNewOrReturningMemberSection && (
          <HubSectionCard id="new-or-returning-member-section" hasError={showErrors && !sections.newOrReturningMember?.completed}>
            {showErrors && !sections.newOrReturningMember?.completed && <HubSectionError cardId="new-or-returning-member-section" sectionTitle={t(($) => $.yourApplication.newOrReturningHeading)} />}
            <CardHeader>
              <CardTitle>{t(($) => $.yourApplication.newOrReturningHeading)}</CardTitle>
              <CardAction>{sections.newOrReturningMember?.completed && <StatusTag status="complete" />}</CardAction>
            </CardHeader>
            <CardContent>
              {defaultState.newOrReturningMember === undefined ? (
                <p>{t(($) => $.yourApplication.newOrReturningDescription)}</p>
              ) : (
                <DefinitionList layout="single-column">
                  <DefinitionListItem term={t(($) => $.yourApplication.previouslyEnrolled)}>{defaultState.newOrReturningMember.isNewOrReturningMember ? t(($) => $.yourApplication.yes) : t(($) => $.yourApplication.no)}</DefinitionListItem>
                  {defaultState.newOrReturningMember.isNewOrReturningMember === true && <DefinitionListItem term={t(($) => $.yourApplication.memberId)}>{defaultState.newOrReturningMember.memberId}</DefinitionListItem>}
                </DefinitionList>
              )}
            </CardContent>
            <CardFooter className="mx-6 border-t px-0">
              <ButtonLink id="edit-button" variant="link" className="p-0" routeId="public/application/$id/new-or-returning-member" params={params} startIcon={faCirclePlus} size="lg">
                {defaultState.newOrReturningMember === undefined ? t(($) => $.yourApplication.addAnswer) : t(($) => $.yourApplication.editAnswer)}
              </ButtonLink>
            </CardFooter>
          </HubSectionCard>
        )}
        <div className="flex flex-row-reverse flex-wrap items-center justify-end gap-3">
          <HubNextButton variant="primary" canContinue={allSectionsCompleted} onValidationFailed={triggerValidation} to={nextRouteId} data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Entry:Continue click">
            {t(($) => $.yourApplication.application)}
          </HubNextButton>
          <NavigationButtonLink variant="secondary" direction="previous" routeId="public/application/$id/eligibility-requirements" params={params} data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Entry:Back click">
            {t(($) => $.yourApplication.beforeYouStart)}
          </NavigationButtonLink>
        </div>
      </div>
    </ErrorSummaryProvider>
  );
}
