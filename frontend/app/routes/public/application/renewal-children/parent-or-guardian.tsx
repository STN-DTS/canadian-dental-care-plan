import { faCirclePlus, faPenToSquare } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';

import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import { loadPublicApplicationRenewalChildState } from '~/.server/routes/helpers/public-application-renewal-child-route-helpers';
import { isAddressSectionCompleted, isCommunicationPreferencesSectionCompleted, isMaritalStatusSectionCompleted, isPhoneNumberSectionCompleted } from '~/.server/routes/helpers/public-application-renewal-section-checks';
import { validateApplicationFlow } from '~/.server/routes/helpers/public-application-route-helpers';
import { getFixedT, getLocale } from '~/.server/utils/locale-utils';
import { Address } from '~/components/address';
import { AppPageTitle } from '~/components/app-page-title';
import { ButtonLink } from '~/components/buttons';
import { CardAction, CardContent, CardFooter, CardHeader, CardTitle } from '~/components/card';
import { DefinitionList, DefinitionListItem } from '~/components/definition-list';
import { ErrorSummary } from '~/components/error-summary';
import { ErrorSummaryProvider } from '~/components/error-summary-provider';
import { HubNextButton, HubSectionCard, HubSectionError } from '~/components/hub-section-card';
import { NavigationButtonLink } from '~/components/navigation-buttons';
import { StatusTag } from '~/components/status-tag';
import { useHubNavigationValidation, useSectionsStatus } from '~/hooks';
import { pageIds } from '~/page-ids';
import { ProgressStepper } from '~/routes/public/application/renewal-children/progress-stepper';
import { mergeMeta } from '~/utils/meta-utils';
import type { RouteHandleData } from '~/utils/route-utils';
import { getTitleMetaTags } from '~/utils/seo-utils';
import { formatSin } from '~/utils/sin-utils';

import type { Route } from './+types/parent-or-guardian';

export const handle = {
  pageIdentifier: pageIds.public.application.renewalChild.parentOrGuardian,
} as const satisfies RouteHandleData;

export const meta: Route.MetaFunction = mergeMeta(({ loaderData }) => getTitleMetaTags(loaderData.meta.title));

export async function loader({ context, params, url }: Route.LoaderArgs) {
  const { appContainer } = context.get(appContext);
  const state = await loadPublicApplicationRenewalChildState({ params, requestUrl: url });
  validateApplicationFlow(state, params, ['renewal-children']);

  const t = await getFixedT(url, ['applicationRenewalChild', 'gcweb']);
  const meta = {
    title: t(($) => $.meta.title.template, { ns: 'gcweb', title: t(($) => $.parentOrGuardian.pageTitle) }),
  };
  const locale = getLocale(url);

  const mailingAddressInfo = state.mailingAddress?.hasChanged
    ? {
        address: state.mailingAddress.value.address,
        city: state.mailingAddress.value.city,
        province: state.mailingAddress.value.province ? await appContainer.get(TYPES.ProvinceTerritoryStateService).getLocalizedProvinceTerritoryStateById(state.mailingAddress.value.province, locale) : undefined,
        postalCode: state.mailingAddress.value.postalCode,
        country: await appContainer.get(TYPES.CountryService).getLocalizedCountryById(state.mailingAddress.value.country, locale),
      }
    : undefined;

  const homeAddressInfo = state.homeAddress?.hasChanged
    ? {
        address: state.homeAddress.value.address,
        city: state.homeAddress.value.city,
        province: state.homeAddress.value.province ? await appContainer.get(TYPES.ProvinceTerritoryStateService).getLocalizedProvinceTerritoryStateById(state.homeAddress.value.province, locale) : undefined,
        postalCode: state.homeAddress.value.postalCode,
        country: await appContainer.get(TYPES.CountryService).getLocalizedCountryById(state.homeAddress.value.country, locale),
      }
    : undefined;

  return {
    state: {
      maritalStatus: state.maritalStatus ? appContainer.get(TYPES.MaritalStatusService).getLocalizedMaritalStatusById(state.maritalStatus, locale) : undefined,
      partnerInformation: state.partnerInformation,
      phoneNumber: state.phoneNumber,
      communicationPreferences: state.communicationPreferences,
      email: state.email,
    },
    mailingAddressInfo,
    homeAddressInfo,
    preferredLanguage: state.communicationPreferences?.hasChanged ? appContainer.get(TYPES.LanguageService).getLocalizedLanguageById(state.communicationPreferences.value.preferredLanguage, locale) : undefined,
    preferredMethod: state.communicationPreferences?.hasChanged ? appContainer.get(TYPES.SunLifeCommunicationMethodService).getLocalizedSunLifeCommunicationMethodById(state.communicationPreferences.value.preferredMethod, locale) : undefined,
    preferredNotificationMethod: state.communicationPreferences?.hasChanged ? appContainer.get(TYPES.GCCommunicationMethodService).getLocalizedGCCommunicationMethodById(state.communicationPreferences.value.preferredNotificationMethod, locale) : undefined,
    sections: {
      maritalStatus: { completed: isMaritalStatusSectionCompleted(state) },
      phoneNumber: { completed: isPhoneNumberSectionCompleted(state) },
      address: { completed: isAddressSectionCompleted(state) },
      communicationPreferences: { completed: isCommunicationPreferencesSectionCompleted(state) },
    },
    meta,
  };
}

export default function NewChildParentOrGuardian({ loaderData, params }: Route.ComponentProps) {
  const { state, mailingAddressInfo, homeAddressInfo, preferredLanguage, preferredMethod, preferredNotificationMethod, sections } = loaderData;
  const { t } = useTranslation(['applicationRenewalChild', 'application']);

  const { completedSectionsLabel, allSectionsCompleted } = useSectionsStatus(sections);
  const { validationAttempt, showErrors, triggerValidation } = useHubNavigationValidation(allSectionsCompleted);

  return (
    <ErrorSummaryProvider actionData={validationAttempt} analyticsArea="CDCP Online Application">
      <AppPageTitle>{t(($) => $.parentOrGuardian.pageHeading)}</AppPageTitle>
      <ProgressStepper activeStep="parentOrGuardian" className="mb-8" />
      <div className="max-w-prose space-y-8">
        <ErrorSummary />
        <div className="space-y-4">
          <p>{t(($) => $.completeAllSections, { ns: 'application' })}</p>
          <p>{completedSectionsLabel}</p>
        </div>
        <HubSectionCard id="marital-status-section" hasError={showErrors && !sections.maritalStatus.completed}>
          {showErrors && !sections.maritalStatus.completed && <HubSectionError cardId="marital-status-section" sectionTitle={t(($) => $.parentOrGuardian.maritalStatus)} />}
          <CardHeader>
            <CardTitle asChild>
              <h2>{t(($) => $.parentOrGuardian.maritalStatus)}</h2>
            </CardTitle>
            <CardAction>{sections.maritalStatus.completed && <StatusTag status="complete" />}</CardAction>
          </CardHeader>
          <CardContent>
            {state.maritalStatus === undefined ? (
              <p>{t(($) => $.parentOrGuardian.selectYourStatus)}</p>
            ) : (
              <DefinitionList layout="single-column">
                <DefinitionListItem term={t(($) => $.parentOrGuardian.maritalStatus)}>{state.maritalStatus.name}</DefinitionListItem>
                {state.partnerInformation && (
                  <>
                    <DefinitionListItem term={t(($) => $.parentOrGuardian.spouseSin)}>{formatSin(state.partnerInformation.socialInsuranceNumber)}</DefinitionListItem>
                    <DefinitionListItem term={t(($) => $.parentOrGuardian.spouseYob)}>{state.partnerInformation.yearOfBirth}</DefinitionListItem>
                    <DefinitionListItem term={t(($) => $.parentOrGuardian.consent)}>{t(($) => $.parentOrGuardian.consentYes)}</DefinitionListItem>
                  </>
                )}
              </DefinitionList>
            )}
          </CardContent>
          <CardFooter className="mx-6 border-t px-0">
            <ButtonLink
              id="edit-marital-button"
              variant="link"
              className="p-0"
              routeId="public/application/$id/marital-status"
              params={params}
              startIcon={sections.maritalStatus.completed ? faPenToSquare : faCirclePlus}
              size="lg"
              data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Renewal_Child:Edit marital click"
            >
              {state.maritalStatus === undefined ? t(($) => $.parentOrGuardian.addMaritalStatus) : t(($) => $.parentOrGuardian.editMaritalStatus)}
            </ButtonLink>
          </CardFooter>
        </HubSectionCard>

        <HubSectionCard id="phone-number-section" hasError={showErrors && !sections.phoneNumber.completed}>
          {showErrors && !sections.phoneNumber.completed && <HubSectionError cardId="phone-number-section" sectionTitle={t(($) => $.parentOrGuardian.phoneNumber)} />}
          <CardHeader>
            <CardTitle asChild>
              <h2>{t(($) => $.parentOrGuardian.phoneNumber)}</h2>
            </CardTitle>
            <CardAction>{sections.phoneNumber.completed && <StatusTag status="complete" />}</CardAction>
          </CardHeader>
          <CardContent>
            {state.phoneNumber?.hasChanged ? (
              <DefinitionList layout="single-column">
                <DefinitionListItem term={t(($) => $.parentOrGuardian.phoneNumber)}>{state.phoneNumber.value.primary}</DefinitionListItem>
                <DefinitionListItem term={t(($) => $.parentOrGuardian.altPhoneNumber)}>{state.phoneNumber.value.alternate ?? t(($) => $.parentOrGuardian.none)}</DefinitionListItem>
              </DefinitionList>
            ) : (
              <p>{t(($) => $.parentOrGuardian.phoneNumberHelp)}</p>
            )}
          </CardContent>
          <CardFooter className="mx-6 border-t px-0">
            <ButtonLink
              id="edit-phone-button"
              variant="link"
              className="p-0"
              routeId="public/application/$id/phone-number"
              params={params}
              startIcon={sections.phoneNumber.completed ? faPenToSquare : faCirclePlus}
              size="lg"
              data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Renewal_Child:Edit phone click"
            >
              {sections.phoneNumber.completed ? t(($) => $.parentOrGuardian.editPhoneNumber) : t(($) => $.parentOrGuardian.addPhoneNumber)}
            </ButtonLink>
          </CardFooter>
        </HubSectionCard>

        <HubSectionCard id="address-section" hasError={showErrors && !sections.address.completed}>
          {showErrors && !sections.address.completed && <HubSectionError cardId="address-section" sectionTitle={t(($) => $.parentOrGuardian.mailingAndHomeAddress)} />}
          <CardHeader>
            <CardTitle asChild>
              <h2>{t(($) => $.parentOrGuardian.mailingAndHomeAddress)}</h2>
            </CardTitle>
            <CardAction>{sections.address.completed && <StatusTag status="complete" />}</CardAction>
          </CardHeader>
          <CardContent>
            {mailingAddressInfo === undefined || homeAddressInfo === undefined ? (
              <p>{t(($) => $.parentOrGuardian.addressHelp)}</p>
            ) : (
              <DefinitionList layout="single-column">
                <DefinitionListItem term={t(($) => $.parentOrGuardian.mailingAddress)}>
                  <Address
                    address={{
                      address: mailingAddressInfo.address,
                      city: mailingAddressInfo.city,
                      provinceState: mailingAddressInfo.province?.abbr,
                      postalZipCode: mailingAddressInfo.postalCode,
                      country: mailingAddressInfo.country.name,
                    }}
                  />
                </DefinitionListItem>
                <DefinitionListItem term={t(($) => $.parentOrGuardian.homeAddress)}>
                  <Address
                    address={{
                      address: homeAddressInfo.address,
                      city: homeAddressInfo.city,
                      provinceState: homeAddressInfo.province?.abbr,
                      postalZipCode: homeAddressInfo.postalCode,
                      country: homeAddressInfo.country.name,
                    }}
                  />
                </DefinitionListItem>
              </DefinitionList>
            )}
          </CardContent>
          <CardFooter className="mx-6 border-t px-0">
            <ButtonLink
              id="edit-address-button"
              variant="link"
              className="p-0"
              routeId="public/application/$id/mailing-address"
              params={params}
              startIcon={sections.address.completed ? faPenToSquare : faCirclePlus}
              size="lg"
              data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Renewal_Child:Edit address click"
            >
              {sections.address.completed ? t(($) => $.parentOrGuardian.editAddress) : t(($) => $.parentOrGuardian.addAddress)}
            </ButtonLink>
          </CardFooter>
        </HubSectionCard>

        <HubSectionCard id="communication-preferences-section" hasError={showErrors && !sections.communicationPreferences.completed}>
          {showErrors && !sections.communicationPreferences.completed && <HubSectionError cardId="communication-preferences-section" sectionTitle={t(($) => $.parentOrGuardian.communicationPreferences)} />}
          <CardHeader>
            <CardTitle asChild>
              <h2>{t(($) => $.parentOrGuardian.communicationPreferences)}</h2>
            </CardTitle>
            <CardAction>{sections.communicationPreferences.completed && <StatusTag status="complete" />}</CardAction>
          </CardHeader>
          <CardContent>
            {state.communicationPreferences?.hasChanged ? (
              <DefinitionList layout="single-column">
                <DefinitionListItem term={t(($) => $.parentOrGuardian.preferredLanguage)}>{preferredLanguage?.name}</DefinitionListItem>
                <DefinitionListItem term={t(($) => $.parentOrGuardian.preferredMethod)}>{preferredMethod?.name}</DefinitionListItem>
                <DefinitionListItem term={t(($) => $.parentOrGuardian.preferredNotificationMethod)}>{preferredNotificationMethod?.name}</DefinitionListItem>
                <DefinitionListItem term={t(($) => $.parentOrGuardian.email)}>{state.email}</DefinitionListItem>
              </DefinitionList>
            ) : (
              <p>{t(($) => $.parentOrGuardian.communicationPreferencesHelp)}</p>
            )}
          </CardContent>
          <CardFooter className="mx-6 border-t px-0">
            <ButtonLink
              id="edit-comms-button"
              variant="link"
              className="p-0"
              routeId="public/application/$id/communication-preferences"
              params={params}
              startIcon={sections.communicationPreferences.completed ? faPenToSquare : faCirclePlus}
              size="lg"
              data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Renewal_Child:Edit comms click"
            >
              {sections.communicationPreferences.completed ? t(($) => $.parentOrGuardian.editCommunicationPreferences) : t(($) => $.parentOrGuardian.addCommunicationPreferences)}
            </ButtonLink>
          </CardFooter>
        </HubSectionCard>

        <div className="flex flex-row-reverse flex-wrap items-center justify-end gap-3">
          <HubNextButton
            variant="primary"
            canContinue={allSectionsCompleted}
            onValidationFailed={triggerValidation}
            routeId="public/application/$id/renewal-children/childrens-application"
            params={params}

            data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Renewal_Child:Continue click"
          >
            {t(($) => $.parentOrGuardian.childrensApplication)}
          </HubNextButton>
          <NavigationButtonLink variant="secondary" direction="previous" routeId="public/application/$id/your-application" params={params} data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Renewal_Child:Back click">
            {t(($) => $.parentOrGuardian.yourApplication)}
          </NavigationButtonLink>
        </div>
      </div>
    </ErrorSummaryProvider>
  );
}
