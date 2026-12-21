import { faPenToSquare } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';

import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import { loadProtectedApplicationIntakeAdultState } from '~/.server/routes/helpers/protected-application-intake-adult-route-helpers';
import { isDentalBenefitsSectionCompleted, isDentalInsuranceSectionCompleted } from '~/.server/routes/helpers/protected-application-intake-section-checks';
import { validateApplicationFlow } from '~/.server/routes/helpers/protected-application-route-helpers';
import { getFixedT, getLocale } from '~/.server/utils/locale-utils';
import { AppPageTitle } from '~/components/app-page-title';
import { ButtonLink } from '~/components/buttons';
import { CardAction, CardContent, CardFooter, CardHeader, CardTitle } from '~/components/card';
import { ErrorSummary } from '~/components/error-summary';
import { ErrorSummaryProvider } from '~/components/error-summary-provider';
import { HubNextButton, HubSectionCard, HubSectionError } from '~/components/hub-section-card';
import { NavigationButtonLink } from '~/components/navigation-buttons';
import { StatusTag } from '~/components/status-tag';
import { useHubNavigationValidation, useSectionsStatus } from '~/hooks';
import { pageIds } from '~/page-ids';
import { ProgressStepper } from '~/routes/protected/application/intake-adult/progress-stepper';
import { mergeMeta } from '~/utils/meta-utils';
import type { RouteHandleData } from '~/utils/route-utils';
import { getTitleMetaTags } from '~/utils/seo-utils';

import type { Route } from './+types/dental-insurance';

export const handle = {
  pageIdentifier: pageIds.protected.application.intakeAdult.dentalInsurance,
} as const satisfies RouteHandleData;

export const meta: Route.MetaFunction = mergeMeta(({ loaderData }) => getTitleMetaTags(loaderData.meta.title));

export async function loader({ context, params, url }: Route.LoaderArgs) {
  const { appContainer } = context.get(appContext);

  const state = await loadProtectedApplicationIntakeAdultState({ params, requestUrl: url });
  validateApplicationFlow(state, params, ['intake-adult']);

  const t = await getFixedT(url, ['protectedApplicationIntakeAdult', 'gcweb']);
  const locale = getLocale(url);
  const meta = {
    title: t(($) => $.meta.title.template, { ns: 'gcweb', title: t(($) => $.dentalInsurance.pageTitle) }),
  };

  const selectedFederalGovernmentInsurancePlan = state.dentalBenefits?.value?.federalSocialProgram
    ? await appContainer.get(TYPES.FederalGovernmentInsurancePlanService).getLocalizedFederalGovernmentInsurancePlanById(state.dentalBenefits.value.federalSocialProgram, locale)
    : undefined;

  const selectedProvincialBenefit = state.dentalBenefits?.value?.provincialTerritorialSocialProgram
    ? await appContainer.get(TYPES.ProvincialGovernmentInsurancePlanService).getLocalizedProvincialGovernmentInsurancePlanById(state.dentalBenefits.value.provincialTerritorialSocialProgram, locale)
    : undefined;

  return {
    state: {
      dentalInsurance: state.dentalInsurance,
      dentalBenefits:
        state.dentalBenefits?.hasChanged === true
          ? {
              federalBenefit: {
                access: state.dentalBenefits.value.hasFederalBenefits,
                benefit: selectedFederalGovernmentInsurancePlan?.name,
              },
              provTerrBenefit: {
                access: state.dentalBenefits.value.hasProvincialTerritorialBenefits,
                benefit: selectedProvincialBenefit?.name,
              },
            }
          : undefined,
    },
    sections: {
      dentalInsurance: { completed: isDentalInsuranceSectionCompleted(state) },
      dentalBenefits: { completed: isDentalBenefitsSectionCompleted(state) },
    },
    meta,
  };
}

export default function NewAdultDentalInsurance({ loaderData, params }: Route.ComponentProps) {
  const { state, sections } = loaderData;
  const { t } = useTranslation(['protectedApplicationIntakeAdult', 'protectedApplication']);

  const { completedSectionsLabel, allSectionsCompleted } = useSectionsStatus(sections);
  const { validationAttempt, showErrors, triggerValidation } = useHubNavigationValidation(allSectionsCompleted);

  return (
    <ErrorSummaryProvider actionData={validationAttempt} analyticsArea="CDCP Online Application-Protected">
      <AppPageTitle>{t(($) => $.dentalInsurance.pageHeading)}</AppPageTitle>
      <ProgressStepper activeStep="dentalInsurance" className="mb-8" />
      <div className="max-w-prose space-y-8">
        <ErrorSummary />
        <div className="space-y-4">
          <p>{t(($) => $.completeAllSections, { ns: 'protectedApplication' })}</p>
          <p>{completedSectionsLabel}</p>
        </div>
        <HubSectionCard id="dental-insurance-section" hasError={showErrors && !sections.dentalInsurance.completed}>
          {showErrors && !sections.dentalInsurance.completed && <HubSectionError cardId="dental-insurance-section" sectionTitle={t(($) => $.dentalInsurance.accessToDentalInsurance)} />}
          <CardHeader>
            <CardTitle asChild>
              <h2>{t(($) => $.dentalInsurance.accessToDentalInsurance)}</h2>
            </CardTitle>
            <CardAction>{sections.dentalInsurance.completed && <StatusTag status="complete" />}</CardAction>
          </CardHeader>
          <CardContent>
            {state.dentalInsurance?.dentalInsuranceEligibilityConfirmation === true ? (
              <p>{state.dentalInsurance.hasDentalInsurance ? t(($) => $.dentalInsurance.dentalInsuranceYes) : t(($) => $.dentalInsurance.dentalInsuranceNo)}</p>
            ) : (
              <p>{t(($) => $.dentalInsurance.dentalInsuranceIndicateStatus)}</p>
            )}
          </CardContent>
          <CardFooter className="mx-6 border-t px-0">
            {sections.dentalInsurance.completed ? (
              <ButtonLink
                id="edit-insurance-button"
                variant="link"
                className="p-0"
                routeId="protected/application/$id/dental-insurance"
                params={params}
                startIcon={faPenToSquare}
                size="lg"
                aria-label={`${t(($) => $.dentalInsurance.editAccessToDentalInsurance)} - ${t(($) => $.dentalInsurance.accessToDentalInsurance)}`}
                data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Protected-Intake_Adult:Edit insurance click"
              >
                {t(($) => $.dentalInsurance.editAccessToDentalInsurance)}
              </ButtonLink>
            ) : (
              <ButtonLink
                id="edit-insurance-button"
                variant="primary"
                routeId="protected/application/$id/dental-insurance"
                params={params}
                aria-label={`${t(($) => $.dentalInsurance.addAnswer)} - ${t(($) => $.dentalInsurance.accessToDentalInsurance)}`}
                data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Protected-Intake_Adult:Edit insurance click"
              >
                {t(($) => $.dentalInsurance.addAnswer)}
              </ButtonLink>
            )}
          </CardFooter>
        </HubSectionCard>

        <HubSectionCard id="dental-benefits-section" hasError={showErrors && !sections.dentalBenefits.completed}>
          {showErrors && !sections.dentalBenefits.completed && <HubSectionError cardId="dental-benefits-section" sectionTitle={t(($) => $.dentalInsurance.otherBenefits)} />}
          <CardHeader>
            <CardTitle asChild>
              <h2>{t(($) => $.dentalInsurance.otherBenefits)}</h2>
            </CardTitle>
            <CardAction>{sections.dentalBenefits.completed && <StatusTag status="complete" />}</CardAction>
          </CardHeader>
          <CardContent>
            {state.dentalBenefits ? (
              state.dentalBenefits.federalBenefit.access || state.dentalBenefits.provTerrBenefit.access ? (
                <div className="space-y-3">
                  <p>{t(($) => $.dentalInsurance.accessToGovernmentBenefitsYes)}</p>
                  <ul className="list-disc space-y-1 pl-7">
                    {state.dentalBenefits.federalBenefit.access && <li>{state.dentalBenefits.federalBenefit.benefit}</li>}
                    {state.dentalBenefits.provTerrBenefit.access && <li>{state.dentalBenefits.provTerrBenefit.benefit}</li>}
                  </ul>
                </div>
              ) : (
                <p>{t(($) => $.dentalInsurance.accessToGovernmentBenefitsNo)}</p>
              )
            ) : (
              <p>{t(($) => $.dentalInsurance.dentalBenefitsIndicateStatus)}</p>
            )}
          </CardContent>
          <CardFooter className="mx-6 border-t px-0">
            {sections.dentalBenefits.completed ? (
              <ButtonLink
                id="edit-benefits-button"
                variant="link"
                className="p-0"
                routeId="protected/application/$id/federal-provincial-territorial-benefits"
                params={params}
                startIcon={faPenToSquare}
                size="lg"
                aria-label={`${t(($) => $.dentalInsurance.editAccessToGovernmentBenefits)} - ${t(($) => $.dentalInsurance.otherBenefits)}`}
                data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Protected-Intake_Adult:Edit benefits click"
              >
                {t(($) => $.dentalInsurance.editAccessToGovernmentBenefits)}
              </ButtonLink>
            ) : (
              <ButtonLink
                id="edit-benefits-button"
                variant="primary"
                routeId="protected/application/$id/federal-provincial-territorial-benefits"
                params={params}
                aria-label={`${t(($) => $.dentalInsurance.addAnswer)} - ${t(($) => $.dentalInsurance.otherBenefits)}`}
                data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Protected-Intake_Adult:Edit benefits click"
              >
                {t(($) => $.dentalInsurance.addAnswer)}
              </ButtonLink>
            )}
          </CardFooter>
        </HubSectionCard>

        <div className="flex flex-row-reverse flex-wrap items-center justify-end gap-3">
          <HubNextButton
            variant="primary"
            canContinue={allSectionsCompleted}
            onValidationFailed={triggerValidation}
            routeId="protected/application/$id/intake-adult/submit"
            params={params}

            data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Protected-Intake_Adult:Continue click"
          >
            {t(($) => $.dentalInsurance.submit)}
          </HubNextButton>
          <NavigationButtonLink
            variant="secondary"
            direction="previous"
            routeId="protected/application/$id/intake-adult/contact-information"
            params={params}
            data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Protected-Intake_Adult:Back click"
          >
            {t(($) => $.dentalInsurance.contactInformation)}
          </NavigationButtonLink>
        </div>
      </div>
    </ErrorSummaryProvider>
  );
}
