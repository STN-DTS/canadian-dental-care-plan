import { useFetcher } from 'react-router';

import { invariant } from '@dts-stn/invariant';
import { faCirclePlus, faPenToSquare } from '@fortawesome/free-solid-svg-icons';
import { announce } from '@react-aria/live-announcer';
import { useTranslation } from 'react-i18next';
import * as z from 'zod';

import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import { loadPublicApplicationRenewalFamilyState } from '~/.server/routes/helpers/public-application-renewal-family-route-helpers';
import { isChildDentalBenefitsSectionCompleted, isChildDentalInsuranceSectionCompleted, isChildInformationSectionCompleted } from '~/.server/routes/helpers/public-application-renewal-section-checks';
import { removeChildState, savePublicApplicationState, validateApplicationFlow } from '~/.server/routes/helpers/public-application-route-helpers';
import { getFixedT, getLocale } from '~/.server/utils/locale-utils';
import { AppPageTitle } from '~/components/app-page-title';
import { Button, ButtonLink } from '~/components/buttons';
import { CardAction, CardContent, CardFooter, CardHeader, CardTitle } from '~/components/card';
import { CsrfTokenInput } from '~/components/csrf-token-input';
import { DefinitionList, DefinitionListItem } from '~/components/definition-list';
import { ErrorSummary } from '~/components/error-summary';
import { ErrorSummaryProvider } from '~/components/error-summary-provider';
import { HubNextButton, HubSectionCard, HubSectionError } from '~/components/hub-section-card';
import { InputError } from '~/components/input-error';
import { NavigationButtonLink } from '~/components/navigation-buttons';
import { StatusTag } from '~/components/status-tag';
import { useCurrentLanguage, useFetcherActionComplete, useFetcherSubmissionState, useHubNavigationValidation } from '~/hooks';
import { pageIds } from '~/page-ids';
import { ProgressStepper } from '~/routes/public/application/renewal-family/progress-stepper';
import { formatClientNumber } from '~/utils/application-code-utils';
import { parseDateString, toLocaleDateString } from '~/utils/date-utils';
import { focusOnNextFrame } from '~/utils/dom-utils';
import { generateId } from '~/utils/id-utils';
import { mergeMeta } from '~/utils/meta-utils';
import type { RouteHandleData } from '~/utils/route-utils';
import { getTitleMetaTags } from '~/utils/seo-utils';
import { formatSin } from '~/utils/sin-utils';

import type { Route } from './+types/childrens-application';

const FORM_ACTION = { add: 'add', remove: 'remove' } as const;

export const handle = {
  pageIdentifier: pageIds.public.application.renewalFamily.childApplication,
} as const satisfies RouteHandleData;

export const meta: Route.MetaFunction = mergeMeta(({ loaderData }) => getTitleMetaTags(loaderData.meta.title));

export async function loader({ context, params, url }: Route.LoaderArgs) {
  const { appContainer } = context.get(appContext);
  const state = await loadPublicApplicationRenewalFamilyState({ params, requestUrl: url });
  validateApplicationFlow(state, params, ['renewal-family']);

  const t = await getFixedT(url, ['applicationRenewalFamily', 'gcweb']);
  const locale = getLocale(url);
  const meta = {
    title: t(($) => $.meta.title.template, { ns: 'gcweb', title: t(($) => $.childrensApplication.pageTitle) }),
  };

  const federalGovernmentInsurancePlanService = appContainer.get(TYPES.FederalGovernmentInsurancePlanService);
  const provincialGovernmentInsurancePlanService = appContainer.get(TYPES.ProvincialGovernmentInsurancePlanService);

  const children = await Promise.all(
    state.children.map(async (child) => {
      const federalGovernmentInsurancePlanProgram = child.dentalBenefits?.value?.federalSocialProgram
        ? await federalGovernmentInsurancePlanService.getLocalizedFederalGovernmentInsurancePlanById(child.dentalBenefits.value.federalSocialProgram, locale)
        : undefined;

      const provincialTerritorialSocialProgram = child.dentalBenefits?.value?.provincialTerritorialSocialProgram
        ? await provincialGovernmentInsurancePlanService.getLocalizedProvincialGovernmentInsurancePlanById(child.dentalBenefits.value.provincialTerritorialSocialProgram, locale)
        : undefined;

      return {
        ...child,
        dentalBenefits:
          child.dentalBenefits?.hasChanged === true
            ? {
                federalBenefit: {
                  access: child.dentalBenefits.value.hasFederalBenefits,
                  benefit: federalGovernmentInsurancePlanProgram?.name,
                },
                provTerrBenefit: {
                  access: child.dentalBenefits.value.hasProvincialTerritorialBenefits,
                  benefit: provincialTerritorialSocialProgram?.name,
                },
              }
            : undefined,
      };
    }),
  );

  return {
    state: {
      children: children,
    },
    childrenSections: state.children.map((child) => ({
      id: child.id,
      sections: {
        childInformation: { completed: isChildInformationSectionCompleted(state, child) },
        childDentalInsurance: { completed: isChildDentalInsuranceSectionCompleted(child) },
        childDentalBenefits: { completed: isChildDentalBenefitsSectionCompleted(child) },
      },
    })),
    meta,
  };
}

export async function action({ params, request, url }: Route.ActionArgs) {
  const state = await loadPublicApplicationRenewalFamilyState({ params, requestUrl: url });
  validateApplicationFlow(state, params, ['renewal-family']);

  const formData = await request.formData();

  const formAction = z.enum(FORM_ACTION).parse(formData.get('_action'));

  if (formAction === FORM_ACTION.add) {
    const childId = generateId();
    const children = [...state.children, { id: childId }];

    await savePublicApplicationState({
      params,
      state: {
        children: children,
      },
    });

    return { operation: FORM_ACTION.add, childId, childNumber: children.length };
  }

  const removeChildId = String(formData.get('childId'));
  const { removedIndex, childNumber, childName } = await removeChildState({ params, childId: removeChildId });

  return { operation: FORM_ACTION.remove, childNumber, childName, removedIndex };
}

export default function NewFamilyChildrensApplication({ loaderData, params }: Route.ComponentProps) {
  const { currentLanguage } = useCurrentLanguage();
  const { state, childrenSections } = loaderData;
  const { t } = useTranslation(['applicationRenewalFamily', 'application', 'common']);
  const fetcher = useFetcher<typeof action>();
  const { isSubmitting } = useFetcherSubmissionState(fetcher);

  useFetcherActionComplete(fetcher, (actionData) => {
    if (actionData.operation === FORM_ACTION.add) {
      announce(
        t(($) => $.childrensApplication.childAddedAnnouncement, { childNumber: actionData.childNumber }),
        'polite',
      );
      focusOnNextFrame(() => document.querySelector<HTMLElement>(`#child-heading-${CSS.escape(actionData.childId)}`));
      return;
    }

    announce(
      actionData.childName
        ? t(($) => $.childrensApplication.childRemovedAnnouncementWithName, { childNumber: actionData.childNumber, childName: actionData.childName })
        : t(($) => $.childrensApplication.childRemovedAnnouncement, { childNumber: actionData.childNumber }),
      'polite',
    );
    focusOnNextFrame(() => {
      const childNowAtRemovedIndex = state.children[actionData.removedIndex];
      const precedingChild = state.children[actionData.removedIndex - 1];
      const childToFocus = childNowAtRemovedIndex ?? precedingChild;
      const focusTargetId = childToFocus ? `child-heading-${childToFocus.id}` : 'add-child';
      return document.getElementById(focusTargetId);
    });
  });

  const allChildrenCompleted = state.children.length > 0 && childrenSections.every((child) => Object.values(child.sections).every((section) => section.completed));
  const { validationAttempt, showErrors, triggerValidation } = useHubNavigationValidation(allChildrenCompleted);
  const totalSectionsCount = childrenSections.reduce((total, child) => total + Object.values(child.sections).length, 0);
  const completedSectionsCount = childrenSections.reduce((total, child) => total + Object.values(child.sections).filter((section) => section.completed).length, 0);

  return (
    <ErrorSummaryProvider actionData={validationAttempt} analyticsArea="CDCP Online Application">
      <AppPageTitle>{t(($) => $.childrensApplication.pageTitle)}</AppPageTitle>
      <ProgressStepper activeStep="childrensApplication" className="mb-8" />
      <div className="max-w-prose space-y-8">
        <ErrorSummary />
        <div className="space-y-4">
          <p>{t(($) => $.completeAllSections, { ns: 'application' })}</p>
          <p>
            {t(($) => $.sectionsCompleted, {
              number: completedSectionsCount,
              count: totalSectionsCount,
              ns: 'common',
            })}
          </p>
        </div>
        {state.children.map((child, index) => {
          const childName = `${child.information?.firstName} ${child.information?.lastName}`;
          const dateOfBirth = child.information?.dateOfBirth ? toLocaleDateString(parseDateString(child.information.dateOfBirth), currentLanguage) : '';

          const sections = childrenSections.find((c) => c.id === child.id)?.sections;
          invariant(sections, 'Expected sections to be defined for child');

          const deleteAriaLabel = child.information ? t(($) => $.childrensApplication.removeChildAccessibleNameWithName, { childNumber: index + 1, childName }) : t(($) => $.childrensApplication.removeChildAccessibleName, { childNumber: index + 1 });

          return (
            <div key={child.id} className={index > 0 ? 'border-t pt-6' : undefined}>
              <div className="mb-4 flex items-center justify-between gap-4">
                <h2 id={`child-heading-${child.id}`} tabIndex={-1} className="font-lato text-2xl font-bold">
                  {t(($) => $.childrensApplication.childTitle, {
                    childNumber: index + 1,
                  })}
                </h2>
                {state.children.length > 1 && (
                  <fetcher.Form method="post" noValidate>
                    <CsrfTokenInput />
                    <input type="hidden" name="childId" value={child.id} />
                    <Button
                      id={`remove-child-${child.id}`}
                      name="_action"
                      value={FORM_ACTION.remove}
                      disabled={isSubmitting}
                      variant="secondary"
                      size="sm"
                      aria-label={deleteAriaLabel}
                      data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Renewal_Family:Remove child - Child(ren) application click"
                    >
                      {t(($) => $.childrensApplication.removeChild)}
                    </Button>
                  </fetcher.Form>
                )}
              </div>
              <HubSectionCard id={`child-${index + 1}-information-section`} hasError={showErrors && !sections.childInformation.completed} className="my-2">
                {showErrors && !sections.childInformation.completed && (
                  <HubSectionError
                    cardId={`child-${index + 1}-information-section`}
                    sectionTitle={t(($) => $.childrensApplication.childInformationCardTitle, {
                      childNumber: index + 1,
                    })}
                  />
                )}
                <CardHeader>
                  <CardTitle asChild>
                    <h3>
                      {t(($) => $.childrensApplication.childInformationCardTitle, {
                        childNumber: index + 1,
                      })}
                    </h3>
                  </CardTitle>
                  <CardAction>{sections.childInformation.completed && <StatusTag status="complete" />}</CardAction>
                </CardHeader>
                <CardContent>
                  {child.information === undefined ? (
                    <p>{t(($) => $.childrensApplication.childInformationIndicate)}</p>
                  ) : (
                    <DefinitionList layout="single-column">
                      {child.information.memberId && <DefinitionListItem term={t(($) => $.childrensApplication.memberIdTitle)}>{formatClientNumber(child.information.memberId)}</DefinitionListItem>}
                      <DefinitionListItem term={t(($) => $.childrensApplication.fullNameTitle)}>{childName}</DefinitionListItem>
                      <DefinitionListItem term={t(($) => $.childrensApplication.dobTitle)}>{dateOfBirth}</DefinitionListItem>
                      <DefinitionListItem term={t(($) => $.childrensApplication.sinTitle)}>{child.information.socialInsuranceNumber ? formatSin(child.information.socialInsuranceNumber) : ''}</DefinitionListItem>
                      <DefinitionListItem term={t(($) => $.childrensApplication.parentGuardianTitle)}>{child.information.isParent ? t(($) => $.childrensApplication.yes) : t(($) => $.childrensApplication.no)}</DefinitionListItem>
                    </DefinitionList>
                  )}
                </CardContent>
                <CardFooter className="mx-6 border-t px-0">
                  <ButtonLink
                    id={`edit-info-button-${child.id}`}
                    variant="link"
                    className="p-0"
                    routeId="public/application/$id/children/$childId/information"
                    params={{ ...params, childId: child.id }}
                    startIcon={sections.childInformation.completed ? faPenToSquare : faCirclePlus}
                    size="lg"
                    data-gc-analytics-customclick={child.information === undefined ? 'ESDC-EDSC:CDCP Online Application Form-Renewal_Family:Add child information click' : 'ESDC-EDSC:CDCP Online Application Form-Renewal_Family:Edit child information click'}
                  >
                    {child.information === undefined
                      ? t(($) => $.childrensApplication.addChildInformation, {
                          childNumber: index + 1,
                        })
                      : t(($) => $.childrensApplication.editChildInformation, {
                          childNumber: index + 1,
                        })}
                  </ButtonLink>
                </CardFooter>
              </HubSectionCard>
              <HubSectionCard id={`child-${index + 1}-dental-insurance-section`} hasError={showErrors && !sections.childDentalInsurance.completed} className="my-2">
                {showErrors && !sections.childDentalInsurance.completed && <HubSectionError cardId={`child-${index + 1}-dental-insurance-section`} sectionTitle={t(($) => $.childrensApplication.childDentalInsuranceCardTitle)} childNumber={index + 1} />}
                <CardHeader>
                  <CardTitle asChild>
                    <h3>{t(($) => $.childrensApplication.childDentalInsuranceCardTitle)}</h3>
                  </CardTitle>
                  <CardAction>{sections.childDentalInsurance.completed && <StatusTag status="complete" />}</CardAction>
                </CardHeader>
                <CardContent>
                  {child.dentalInsurance === undefined ? (
                    <p>{t(($) => $.childrensApplication.childDentalInsuranceIndicateStatus)}</p>
                  ) : (
                    <p>{child.dentalInsurance.hasDentalInsurance ? t(($) => $.childrensApplication.dentalInsuranceYes) : t(($) => $.childrensApplication.dentalInsuranceNo)}</p>
                  )}
                </CardContent>
                <CardFooter className="mx-6 border-t px-0">
                  <ButtonLink
                    id={`edit-insurance-button-${child.id}`}
                    variant="link"
                    className="p-0"
                    routeId="public/application/$id/children/$childId/dental-insurance"
                    params={{ ...params, childId: child.id }}
                    startIcon={sections.childDentalInsurance.completed ? faPenToSquare : faCirclePlus}
                    size="lg"
                    aria-label={
                      child.dentalInsurance === undefined
                        ? `${t(($) => $.childrensApplication.addChildDentalInsurance)} - ${t(($) => $.childrensApplication.childDentalInsuranceCardTitle)}`
                        : `${t(($) => $.childrensApplication.editChildDentalInsurance)} - ${t(($) => $.childrensApplication.childDentalInsuranceCardTitle)}`
                    }
                    data-gc-analytics-customclick={
                      child.dentalInsurance === undefined ? 'ESDC-EDSC:CDCP Online Application Form-Renewal_Family:Add child dental insurance click' : 'ESDC-EDSC:CDCP Online Application Form-Renewal_Family:Edit child dental insurance click'
                    }
                  >
                    {child.dentalInsurance === undefined ? t(($) => $.childrensApplication.addChildDentalInsurance) : t(($) => $.childrensApplication.editChildDentalInsurance)}
                  </ButtonLink>
                </CardFooter>
              </HubSectionCard>
              <HubSectionCard id={`child-${index + 1}-dental-benefits-section`} hasError={showErrors && !sections.childDentalBenefits.completed} className="my-2">
                {showErrors && !sections.childDentalBenefits.completed && <HubSectionError cardId={`child-${index + 1}-dental-benefits-section`} sectionTitle={t(($) => $.childrensApplication.childDentalBenefitsCardTitle)} childNumber={index + 1} />}
                <CardHeader>
                  <CardTitle asChild>
                    <h3>{t(($) => $.childrensApplication.childDentalBenefitsCardTitle)}</h3>
                  </CardTitle>
                  <CardAction>{sections.childDentalBenefits.completed && <StatusTag status="complete" />}</CardAction>
                </CardHeader>
                <CardContent>
                  {child.dentalBenefits === undefined ? (
                    <p>{t(($) => $.childrensApplication.childDentalBenefitsIndicateStatus)}</p>
                  ) : child.dentalBenefits.federalBenefit.access || child.dentalBenefits.provTerrBenefit.access ? (
                    <div className="space-y-3">
                      <p>{t(($) => $.childrensApplication.dentalBenefitsYes)}</p>
                      <ul className="list-disc space-y-1 pl-7">
                        {child.dentalBenefits.federalBenefit.access && <li>{child.dentalBenefits.federalBenefit.benefit}</li>}
                        {child.dentalBenefits.provTerrBenefit.access && <li>{child.dentalBenefits.provTerrBenefit.benefit}</li>}
                      </ul>
                    </div>
                  ) : (
                    <p>{t(($) => $.childrensApplication.dentalBenefitsNo)}</p>
                  )}
                </CardContent>
                <CardFooter className="mx-6 border-t px-0">
                  <ButtonLink
                    id={`edit-benefits-button-${child.id}`}
                    variant="link"
                    className="p-0"
                    routeId="public/application/$id/children/$childId/federal-provincial-territorial-benefits"
                    params={{ ...params, childId: child.id }}
                    startIcon={sections.childDentalBenefits.completed ? faPenToSquare : faCirclePlus}
                    size="lg"
                    aria-label={
                      child.dentalBenefits === undefined
                        ? `${t(($) => $.childrensApplication.addChildDentalBenefits)} - ${t(($) => $.childrensApplication.childDentalBenefitsCardTitle)}`
                        : `${t(($) => $.childrensApplication.editChildDentalBenefits)} - ${t(($) => $.childrensApplication.childDentalBenefitsCardTitle)}`
                    }
                    data-gc-analytics-customclick={
                      child.dentalBenefits === undefined ? 'ESDC-EDSC:CDCP Online Application Form-Renewal_Family:Add child dental benefits click' : 'ESDC-EDSC:CDCP Online Application Form-Renewal_Family:Edit child dental benefits click'
                    }
                  >
                    {child.dentalBenefits === undefined ? t(($) => $.childrensApplication.addChildDentalBenefits) : t(($) => $.childrensApplication.editChildDentalBenefits)}
                  </ButtonLink>
                </CardFooter>
              </HubSectionCard>
            </div>
          );
        })}
        <fetcher.Form method="post" noValidate>
          <CsrfTokenInput />
          {showErrors && state.children.length === 0 && <InputError id="no-children-error" className="mb-4" fieldId="add-child" message={t(($) => $.hubNavigationValidation.noChildren, { ns: 'common' })} />}
          <Button
            variant="primary"
            id="add-child"
            name="_action"
            value={FORM_ACTION.add}
            disabled={isSubmitting}
            aria-label={t(($) => $.childrensApplication.addChildAccessibleName, { childNumber: state.children.length + 1 })}
            data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Renewal_Family:Add child - Child(ren) application click"
          >
            {t(($) => $.childrensApplication.addChild)}
          </Button>
        </fetcher.Form>

        <div className="flex flex-row-reverse flex-wrap items-center justify-end gap-3">
          <HubNextButton
            variant="primary"
            canContinue={allChildrenCompleted}
            onValidationFailed={triggerValidation}
            routeId="public/application/$id/renewal-family/submit"
            params={params}

            data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Renewal_Family:Continue click"
          >
            {t(($) => $.childrensApplication.submitBtn)}
          </HubNextButton>
          <NavigationButtonLink variant="secondary" direction="previous" routeId="public/application/$id/renewal-family/dental-insurance" params={params} data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Renewal_Family:Back click">
            {t(($) => $.childrensApplication.backBtn)}
          </NavigationButtonLink>
        </div>
      </div>
    </ErrorSummaryProvider>
  );
}
