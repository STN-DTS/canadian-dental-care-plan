import { redirect } from 'react-router';

import { invariant } from '@dts-stn/invariant';
import { ATTR_URL_PATH } from '@opentelemetry/semantic-conventions';

import { createLogger } from '~/.server/logging';
import { ATTR_CDCP_APPLICATION_ID, ATTR_CDCP_REDIRECT_TARGET } from '~/.server/logging/log-attributes';
import { getAllowedTypeOfApplication, maritalStatusHasPartner } from '~/.server/routes/helpers/base-application-route-helpers';
import type { ApplicationStateParams, ProtectedApplicationState } from '~/.server/routes/helpers/protected-application-route-helpers';
import { getContextualAgeCategoryFromDate, getProtectedApplicationState } from '~/.server/routes/helpers/protected-application-route-helpers';
import { getPathById } from '~/utils/route-utils';
import { isEmail } from '~/utils/string-utils';

type ProtectedApplicationRenewalAdultState = OmitStrict<ProtectedApplicationState, 'clientApplication'> & {
  clientApplication: NonNullable<ProtectedApplicationState['clientApplication']>;
};

interface LoadProtectedApplicationRenewalAdultStateArgs {
  params: ApplicationStateParams;
  requestUrl: URL;
}

/**
 * Loads protected application renewal adult state.
 * @param args - The arguments.
 * @returns The loaded adult state.
 */
export async function loadProtectedApplicationRenewalAdultState({ params, requestUrl }: LoadProtectedApplicationRenewalAdultStateArgs): Promise<ProtectedApplicationRenewalAdultState> {
  const log = createLogger('protected-application-renewal-adult-route-helpers/loadProtectedApplicationRenewalAdultState');
  const { pathname } = requestUrl;
  const applicationState = await getProtectedApplicationState({ params });

  if (applicationState.context !== 'renewal' || applicationState.typeOfApplication !== 'adult') {
    throw redirect(getPathById('protected/application/$id/type-application', params));
  }

  // Redirect to the confirmation page if the application has been submitted and
  // the current route is not the confirmation page.
  const confirmationRouteUrl = getPathById('protected/application/$id/renewal-adult/confirmation', params);

  if (applicationState.submissionInfo && !pathname.endsWith(confirmationRouteUrl)) {
    log.debug('Application already submitted; redirecting to confirmation', { [ATTR_URL_PATH]: pathname, [ATTR_CDCP_REDIRECT_TARGET]: confirmationRouteUrl, [ATTR_CDCP_APPLICATION_ID]: applicationState.id });
    throw redirect(confirmationRouteUrl);
  }

  // Redirect to the first flow page if the application has not been submitted and
  // the current route is the confirmation page.
  const typeOfApplicationRouteUrl = getPathById('protected/application/$id/your-application', params);

  if (!applicationState.submissionInfo && pathname.endsWith(confirmationRouteUrl)) {
    log.debug('Application not submitted; redirecting to application overview', { [ATTR_URL_PATH]: pathname, [ATTR_CDCP_REDIRECT_TARGET]: typeOfApplicationRouteUrl, [ATTR_CDCP_APPLICATION_ID]: applicationState.id });
    throw redirect(typeOfApplicationRouteUrl);
  }

  const { clientApplication, ...rest } = applicationState;
  invariant(clientApplication, 'clientApplication must be defined in the protected renewal adult application state');
  return { ...rest, clientApplication };
}

interface LoadProtectedApplicationRenewalAdultStateForReviewArgs {
  params: ApplicationStateParams;
  requestUrl: URL;
}

/**
 * Loads the application renewal adult state for the review page. It validates the state and throws a redirect if invalid.
 * @param args - The arguments.
 * @returns The validated adult state.
 */
export async function loadProtectedApplicationRenewalAdultStateForReview({ params, requestUrl }: LoadProtectedApplicationRenewalAdultStateForReviewArgs) {
  const state = await loadProtectedApplicationRenewalAdultState({ params, requestUrl });
  return validateProtectedRenewAdultStateForReview({ params, state });
}

interface ValidateProtectedRenewAdultStateForReviewArgs {
  params: ApplicationStateParams;
  state: ProtectedApplicationRenewalAdultState;
}

export function validateProtectedRenewAdultStateForReview({ params, state }: ValidateProtectedRenewAdultStateForReviewArgs) {
  const {
    channelCode,
    applicantInformation,
    applicationYear,
    clientApplication,
    context,
    communicationPreferences,
    phoneNumber,
    dentalBenefits,
    dentalInsurance,
    email,
    emailVerified,
    hasFiledTaxes,
    homeAddress,
    id,
    isHomeAddressSameAsMailingAddress,
    lastUpdatedOn,
    livingIndependently,
    mailingAddress,
    maritalStatus,
    partnerInformation,
    submissionInfo,
    termsAndConditions,
    typeOfApplication,
    children,
  } = state;

  if (termsAndConditions === undefined) {
    throw redirect(getPathById('protected/application/$id/renewal/eligibility-requirements', params));
  }

  if (context !== 'renewal') {
    throw redirect(getPathById('protected/application/$id/your-application', params));
  }

  if (typeOfApplication !== 'adult') {
    throw redirect(getPathById('protected/application/$id/your-application', params));
  }

  if (getAllowedTypeOfApplication({ context, clientApplication }).includes(typeOfApplication) === false) {
    throw redirect(getPathById('protected/application/$id/your-application', params));
  }

  if (hasFiledTaxes === undefined) {
    throw redirect(getPathById('protected/application/$id/renewal/eligibility-requirements', params));
  }

  if (hasFiledTaxes === false) {
    throw redirect(getPathById('protected/application/$id/renewal/eligibility-requirements', params));
  }

  if (applicantInformation === undefined) {
    throw redirect(getPathById('protected/application/$id/your-application', params));
  }

  const ageCategory = getContextualAgeCategoryFromDate(applicantInformation.dateOfBirth, applicationYear);

  if (ageCategory === 'children') {
    throw redirect(getPathById('protected/application/$id/renew', params));
  }

  if (ageCategory === 'youth' && livingIndependently !== true) {
    throw redirect(getPathById('protected/application/$id/renew', params));
  }

  if (maritalStatus === undefined) {
    throw redirect(getPathById('protected/application/$id/renewal-adult/marital-status', params));
  }

  if (maritalStatusHasPartner(maritalStatus) && !partnerInformation) {
    throw redirect(getPathById('protected/application/$id/renewal-adult/marital-status', params));
  }

  if (!maritalStatusHasPartner(maritalStatus) && partnerInformation) {
    throw redirect(getPathById('protected/application/$id/renewal-adult/marital-status', params));
  }

  if (phoneNumber === undefined) {
    throw redirect(getPathById('protected/application/$id/renewal-adult/contact-information', params));
  }

  if (mailingAddress === undefined) {
    throw redirect(getPathById('protected/application/$id/renewal-adult/contact-information', params));
  }

  if (communicationPreferences === undefined) {
    throw redirect(getPathById('protected/application/$id/renewal-adult/contact-information', params));
  }

  if (!email || !isEmail(email) || !emailVerified) {
    throw redirect(getPathById('protected/application/$id/renewal-adult/contact-information', params));
  }

  if (dentalInsurance === undefined) {
    throw redirect(getPathById('protected/application/$id/renewal-adult/dental-insurance', params));
  }

  if (
    dentalBenefits === undefined ||
    // if dental benefits has not changed and there is no existing value for dental benefits in the application,
    // redirect to dental benefits page
    (!dentalBenefits.hasChanged && clientApplication.dentalBenefits === undefined)
  ) {
    throw redirect(getPathById('protected/application/$id/renewal-adult/dental-insurance', params));
  }

  return {
    channelCode,
    ageCategory,
    applicantInformation,
    applicationYear,
    clientApplication,
    context,
    communicationPreferences,
    phoneNumber,
    dentalBenefits,
    dentalInsurance,
    email,
    emailVerified,
    hasFiledTaxes,
    homeAddress,
    id,
    isHomeAddressSameAsMailingAddress,
    lastUpdatedOn,
    livingIndependently,
    mailingAddress,
    maritalStatus,
    partnerInformation,
    submissionInfo,
    termsAndConditions,
    typeOfApplication,
    children,
  } as const;
}
