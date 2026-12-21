import { faPenToSquare } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';

import { TYPES } from '~/.server/constants';
import { appContext } from '~/.server/context/app-context';
import { loadProtectedApplicationIntakeChildState } from '~/.server/routes/helpers/protected-application-intake-child-route-helpers';
import { isAddressSectionCompleted, isCommunicationPreferencesSectionCompleted, isEmailSectionCompleted, isMaritalStatusSectionCompleted, isPhoneNumberSectionCompleted } from '~/.server/routes/helpers/protected-application-intake-section-checks';
import { validateApplicationFlow } from '~/.server/routes/helpers/protected-application-route-helpers';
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
import { ProgressStepper } from '~/routes/protected/application/intake-children/progress-stepper';
import { mergeMeta } from '~/utils/meta-utils';
import type { RouteHandleData } from '~/utils/route-utils';
import { getTitleMetaTags } from '~/utils/seo-utils';
import { formatSin } from '~/utils/sin-utils';

import type { Route } from './+types/parent-or-guardian';

export const handle = {
  pageIdentifier: pageIds.protected.application.intakeChild.parentOrGuardian,
} as const satisfies RouteHandleData;

export const meta: Route.MetaFunction = mergeMeta(({ loaderData }) => getTitleMetaTags(loaderData.meta.title));

export async function loader({ context, params, url }: Route.LoaderArgs) {
  const { appContainer } = context.get(appContext);

  const state = await loadProtectedApplicationIntakeChildState({ params, requestUrl: url });
  validateApplicationFlow(state, params, ['intake-children']);

  const t = await getFixedT(url, ['protectedApplicationIntakeChild', 'gcweb']);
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
    sections: {
      maritalStatus: { completed: isMaritalStatusSectionCompleted(state) },
      phoneNumber: { completed: isPhoneNumberSectionCompleted(state) },
      address: { completed: isAddressSectionCompleted(state) },
      communicationPreferences: { completed: isCommunicationPreferencesSectionCompleted(state) },
      email: { completed: isEmailSectionCompleted(state) },
    },
    meta,
  };
}

export default function ProtectedNewChildParentOrGuardian({ loaderData, params }: Route.ComponentProps) {
  const { state, mailingAddressInfo, homeAddressInfo, preferredLanguage, preferredMethod, sections } = loaderData;
  const { t } = useTranslation(['protectedApplicationIntakeChild', 'protectedApplication']);

  const { completedSectionsLabel, allSectionsCompleted } = useSectionsStatus(sections);
  const { validationAttempt, showErrors, triggerValidation } = useHubNavigationValidation(allSectionsCompleted);

  return (
    <ErrorSummaryProvider actionData={validationAttempt} analyticsArea="CDCP Online Application-Protected">
      <AppPageTitle>{t(($) => $.parentOrGuardian.pageHeading)}</AppPageTitle>
      <ProgressStepper activeStep="parentOrGuardian" className="mb-8" />
      <div className="max-w-prose space-y-8">
        <ErrorSummary />
        <div className="space-y-4">
          <p>{t(($) => $.completeAllSections, { ns: 'protectedApplication' })}</p>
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
            {sections.maritalStatus.completed ? (
              <ButtonLink
                id="edit-marital-button"
                variant="link"
                className="p-0"
                routeId="protected/application/$id/marital-status"
                params={params}
                startIcon={faPenToSquare}
                size="lg"
                data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Protected-Intake_Child:Edit marital click"
              >
                {t(($) => $.parentOrGuardian.editMaritalStatus)}
              </ButtonLink>
            ) : (
              <ButtonLink id="edit-marital-button" variant="primary" routeId="protected/application/$id/marital-status" params={params} data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Protected-Intake_Child:Edit marital click">
                {t(($) => $.parentOrGuardian.addMaritalStatus)}
              </ButtonLink>
            )}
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
            {sections.phoneNumber.completed ? (
              <ButtonLink
                id="edit-phone-button"
                variant="link"
                className="p-0"
                routeId="protected/application/$id/phone-number"
                params={params}
                startIcon={faPenToSquare}
                size="lg"
                data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Protected-Intake_Child:Edit phone click"
              >
                {t(($) => $.parentOrGuardian.editPhoneNumber)}
              </ButtonLink>
            ) : (
              <ButtonLink id="edit-phone-button" variant="primary" routeId="protected/application/$id/phone-number" params={params} data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Protected-Intake_Child:Edit phone click">
                {t(($) => $.parentOrGuardian.addPhoneNumber)}
              </ButtonLink>
            )}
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
            {sections.address.completed ? (
              <ButtonLink
                id="edit-address-button"
                variant="link"
                className="p-0"
                routeId="protected/application/$id/mailing-address"
                params={params}
                startIcon={faPenToSquare}
                size="lg"
                data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Protected-Intake_Child:Edit address click"
              >
                {t(($) => $.parentOrGuardian.editAddress)}
              </ButtonLink>
            ) : (
              <ButtonLink id="edit-address-button" variant="primary" routeId="protected/application/$id/mailing-address" params={params} data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Protected-Intake_Child:Edit address click">
                {t(($) => $.parentOrGuardian.addAddress)}
              </ButtonLink>
            )}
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
              </DefinitionList>
            ) : (
              <p>{t(($) => $.parentOrGuardian.communicationPreferencesHelp)}</p>
            )}
          </CardContent>
          <CardFooter className="mx-6 border-t px-0">
            {sections.communicationPreferences.completed ? (
              <ButtonLink
                id="edit-comms-button"
                variant="link"
                className="p-0"
                routeId="protected/application/$id/communication-preferences"
                params={params}
                startIcon={faPenToSquare}
                size="lg"
                data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Protected-Intake_Child:Edit comms click"
              >
                {t(($) => $.parentOrGuardian.editCommunicationPreferences)}
              </ButtonLink>
            ) : (
              <ButtonLink id="edit-comms-button" variant="primary" routeId="protected/application/$id/communication-preferences" params={params} data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Protected-Intake_Child:Edit comms click">
                {t(($) => $.parentOrGuardian.addCommunicationPreferences)}
              </ButtonLink>
            )}
          </CardFooter>
        </HubSectionCard>

        <HubSectionCard id="email-section" hasError={showErrors && !sections.email.completed}>
          {showErrors && !sections.email.completed && <HubSectionError cardId="email-section" sectionTitle={t(($) => $.parentOrGuardian.email)} />}
          <CardHeader>
            <CardTitle asChild>
              <h2>{t(($) => $.parentOrGuardian.email)}</h2>
            </CardTitle>
            <CardAction>{sections.email.completed && <StatusTag status="complete" />}</CardAction>
          </CardHeader>
          <CardContent>{loaderData.state.email === undefined ? <p>{t(($) => $.parentOrGuardian.emailHelp)}</p> : <p>{loaderData.state.email}</p>}</CardContent>
          <CardFooter className="mx-6 border-t px-0">
            {sections.email.completed ? (
              <ButtonLink
                id="edit-email-button"
                variant="link"
                className="p-0"
                routeId="protected/application/$id/email"
                params={params}
                startIcon={faPenToSquare}
                size="lg"
                data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Protected-Intake_Child:Edit email click"
              >
                {t(($) => $.parentOrGuardian.editEmail)}
              </ButtonLink>
            ) : (
              <ButtonLink id="edit-email-button" variant="primary" routeId="protected/application/$id/email" params={params} data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Protected-Intake_Child:Edit email click">
                {t(($) => $.parentOrGuardian.addEmail)}
              </ButtonLink>
            )}
          </CardFooter>
        </HubSectionCard>

        <div className="flex flex-row-reverse flex-wrap items-center justify-end gap-3">
          <HubNextButton
            variant="primary"
            canContinue={allSectionsCompleted}
            onValidationFailed={triggerValidation}
            routeId="protected/application/$id/intake-children/childrens-application"
            params={params}

            data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Protected-Intake_Child:Continue click"
          >
            {t(($) => $.parentOrGuardian.childrensApplication)}
          </HubNextButton>
          <NavigationButtonLink variant="secondary" direction="previous" routeId="protected/application/$id/your-application" params={params} data-gc-analytics-customclick="ESDC-EDSC:CDCP Online Application Form-Protected-Intake_Child:Back click">
            {t(($) => $.parentOrGuardian.yourApplication)}
          </NavigationButtonLink>
        </div>
      </div>
    </ErrorSummaryProvider>
  );
}
