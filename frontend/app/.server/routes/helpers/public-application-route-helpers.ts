import { data, redirect, redirectDocument } from 'react-router';
import type { Params } from 'react-router';

import { ATTR_URL_PATH } from '@opentelemetry/semantic-conventions';
// session.id is currently an incubating OpenTelemetry convention.
import { ATTR_SESSION_ID } from '@opentelemetry/semantic-conventions/incubating';
import { Option } from 'effect';
import type { ArrayElement, PickDeep, ReadonlyDeep } from 'type-fest';

import { getSessionStorages } from '~/.server/context/session-storages-context';
import type { ClientApplicationRenewalEligibleDto } from '~/.server/domain/dtos';
import { createLogger } from '~/.server/logging';
import { ATTR_CDCP_APPLICATION_ALLOWED_FLOWS, ATTR_CDCP_APPLICATION_CHILD_ID, ATTR_CDCP_APPLICATION_FLOW, ATTR_CDCP_APPLICATION_ID, ATTR_CDCP_REDIRECT_TARGET, ATTR_CDCP_SESSION_KEY } from '~/.server/logging/log-attributes';
import { getUrl } from '~/.server/middlewares/context-storage';
import { countApplicationStateOutcome } from '~/.server/observability/application-state-metrics';
import { PublicApplicationStorageKey } from '~/.server/routes/data/session-storage-keys';
import type {
  BaseApplicationAddressDeclaredChangeState,
  BaseApplicationApplicantInformationState,
  BaseApplicationChannelCodeState,
  BaseApplicationChildState,
  BaseApplicationCommunicationPreferencesDeclaredChangeState,
  BaseApplicationContextState,
  BaseApplicationDentalBenefitsDeclaredChangeState,
  BaseApplicationDentalInsuranceState,
  BaseApplicationPartnerInformationState,
  BaseApplicationPhoneNumberDeclaredChangeState,
  BaseApplicationSubmissionInfoState,
  BaseApplicationSubmitTermsState,
  BaseApplicationTermsAndConditionsState,
  BaseApplicationTypeOfApplicationState,
  BaseApplicationVerifyEmailState,
  BaseApplicationYearState,
} from '~/.server/routes/helpers/base-application-route-helpers';
import { getAgeCategoryFromAge, getAgeCategoryReferenceDate } from '~/.server/routes/helpers/base-application-route-helpers';
import { getEnv } from '~/.server/utils/env-utils';
import { throwAppError } from '~/.server/utils/error-utils';
import { getLocaleFromParams } from '~/.server/utils/locale-utils';
import { getCdcpWebsiteApplyUrl } from '~/.server/utils/url-utils';
import { ErrorCodes } from '~/errors/error-codes';
import { getAgeFromDateString, parseDateString, parseDateTimeString } from '~/utils/date-utils';
import { generateId } from '~/utils/id-utils';
import { getPathById } from '~/utils/route-utils';

export type PublicApplicationStateSessionKey = `public-application-flow-${string}`;

export type PublicApplicationInputModelState = 'full' | 'simplified';

export type PublicApplicationState = ReadonlyDeep<{
  /**
   * The unique identifier for the public application.
   */
  id: string;
  channelCode: ExtractStrict<BaseApplicationChannelCodeState, 'public'>;
  context: BaseApplicationContextState;
  inputModel?: PublicApplicationInputModelState;
  lastUpdatedOn: string;
  applicantInformation?: BaseApplicationApplicantInformationState;
  applicationYear: BaseApplicationYearState;
  children: BaseApplicationChildState[];
  communicationPreferences?: BaseApplicationCommunicationPreferencesDeclaredChangeState;
  email?: string;
  verifyEmail?: BaseApplicationVerifyEmailState;
  emailVerified?: boolean;
  maritalStatus?: string;
  dentalBenefits?: BaseApplicationDentalBenefitsDeclaredChangeState;
  dentalInsurance?: BaseApplicationDentalInsuranceState;
  livingIndependently?: boolean;
  partnerInformation?: BaseApplicationPartnerInformationState;
  isHomeAddressSameAsMailingAddress?: boolean;
  mailingAddress?: BaseApplicationAddressDeclaredChangeState;
  homeAddress?: BaseApplicationAddressDeclaredChangeState;
  phoneNumber?: BaseApplicationPhoneNumberDeclaredChangeState;
  submitTerms?: BaseApplicationSubmitTermsState;
  submissionInfo?: BaseApplicationSubmissionInfoState;
  hasFiledTaxes?: boolean;
  termsAndConditions?: BaseApplicationTermsAndConditionsState;
  typeOfApplication?: BaseApplicationTypeOfApplicationState;
  clientApplication?: ClientApplicationRenewalEligibleDto;
  newOrReturningMember?: {
    isNewOrReturningMember: boolean;
    memberId?: string;
  };
}>;

export type PublicApplicationApplicantInformationState = NonNullable<PublicApplicationState['applicantInformation']>;
export type PublicApplicationChildInformationState = NonNullable<PublicApplicationChildState['information']>;
export type PublicApplicationChildrenState = PublicApplicationState['children'];
export type PublicApplicationChildSinState = Pick<NonNullable<PublicApplicationChildState['information']>, 'hasSocialInsuranceNumber' | 'socialInsuranceNumber'>;
export type PublicApplicationChildState = PublicApplicationChildrenState[number];
export type PublicApplicationCommunicationPreferencesState = NonNullable<NonNullable<PublicApplicationState['communicationPreferences']>['value']>;
export type PublicApplicationDentalFederalBenefitsState = Pick<NonNullable<NonNullable<PublicApplicationState['dentalBenefits']>['value']>, 'federalSocialProgram' | 'hasFederalBenefits'>;
export type PublicApplicationDentalProvincialTerritorialBenefitsState = Pick<NonNullable<NonNullable<PublicApplicationState['dentalBenefits']>['value']>, 'hasProvincialTerritorialBenefits' | 'province' | 'provincialTerritorialSocialProgram'>;
export type PublicApplicationPartnerInformationState = NonNullable<PublicApplicationState['partnerInformation']>;
export type PublicApplicationTypeOfApplicationState = NonNullable<PublicApplicationState['typeOfApplication']>;
export type PublicApplicationNewOrReturningMemberState = NonNullable<PublicApplicationState['newOrReturningMember']>;

/**
 * Gets the public application store for the current session.
 *
 * @returns The public application store for the current session.
 */
function getSessionStore() {
  const sessionStorages = getSessionStorages();
  return sessionStorages.publicApplication;
}

export type ApplicationStateParams = {
  id: string;
  lang: string;
};

interface LoadStateArgs {
  params: ApplicationStateParams;
}

function getConfirmationRouteUrl(state: Pick<PublicApplicationState, 'inputModel' | 'typeOfApplication'>, params: ApplicationStateParams): string | undefined {
  if (!state.inputModel || !state.typeOfApplication || state.typeOfApplication === 'delegate') {
    return undefined;
  }

  return getPathById(`public/application/$id/${state.inputModel}-${state.typeOfApplication}/confirmation`, params);
}

/**
 * Gets public application state.
 * @param args - The arguments.
 * @returns The public application state.
 */
export async function getPublicApplicationState({ params }: LoadStateArgs): Promise<PublicApplicationState> {
  const log = createLogger('public-application-route-helpers/loadApplicationState');
  const locale = getLocaleFromParams(params);
  const cdcpWebsiteApplicationUrl = getCdcpWebsiteApplyUrl(locale);
  const sessionStore = getSessionStore();

  if (!params.id) {
    log.debug('Missing application flow ID; redirecting to CDCP application website', { [ATTR_SESSION_ID]: sessionStore.sessionId });
    throw redirectDocument(cdcpWebsiteApplicationUrl);
  }

  const stateOption = await sessionStore.find(new PublicApplicationStorageKey({ flowId: params.id }));

  if (Option.isNone(stateOption)) {
    countApplicationStateOutcome('public', 'missing');
    log.debug('Application session state not found; redirecting to CDCP application website', {
      [ATTR_CDCP_SESSION_KEY]: params.id,
      [ATTR_SESSION_ID]: sessionStore.sessionId,
    });
    throw redirectDocument(cdcpWebsiteApplicationUrl);
  }

  const state = stateOption.value;

  // Validate channelCode to ensure the session state is consistent with public application expectations
  const channelCode = state.channelCode as string | undefined;

  if (channelCode !== undefined && channelCode !== 'public') {
    throwAppError('Public session state has another channel.', ErrorCodes.APP_STATE_PUBLIC_CHANNEL_MISMATCH);
  }

  if (state.submissionInfo) {
    const { SESSION_EXPIRES_SECONDS } = getEnv();
    const submittedOn = parseDateTimeString(state.submissionInfo.submittedOn);

    if (Temporal.Instant.compare(Temporal.Now.instant(), submittedOn.add({ seconds: SESSION_EXPIRES_SECONDS })) >= 0) {
      await sessionStore.delete(new PublicApplicationStorageKey({ flowId: state.id }));
      countApplicationStateOutcome('public', 'expired');
      log.debug('Submitted application session state expired; redirecting to CDCP application website', {
        [ATTR_CDCP_SESSION_KEY]: state.id,
        [ATTR_SESSION_ID]: sessionStore.sessionId,
      });
      throw redirectDocument(cdcpWebsiteApplicationUrl);
    }

    const confirmationRouteUrl = getConfirmationRouteUrl(state, params);
    const { pathname } = getUrl();

    if (confirmationRouteUrl && !pathname.endsWith(confirmationRouteUrl)) {
      log.debug('Application already submitted; redirecting to confirmation', {
        [ATTR_URL_PATH]: pathname,
        [ATTR_CDCP_REDIRECT_TARGET]: confirmationRouteUrl,
        [ATTR_CDCP_APPLICATION_ID]: state.id,
      });
      throw redirect(confirmationRouteUrl);
    }
  }

  return {
    ...state,
    // Default to 'public' if channelCode is missing to maintain backward compatibility
    channelCode: channelCode ?? 'public',
  };
}

interface SavePublicApplicationStateArgs {
  params: ApplicationStateParams;
  state: Partial<OmitStrict<PublicApplicationState, 'id' | 'lastUpdatedOn' | 'applicationYear' | 'context' | 'channelCode'>>;
}

/**
 * Saves public application state.
 * @param args - The arguments.
 * @returns The new public application state.
 */
export async function savePublicApplicationState({ params, state }: SavePublicApplicationStateArgs): Promise<PublicApplicationState> {
  const log = createLogger('public-application-route-helpers/saveApplicationState');
  const currentState = await getPublicApplicationState({ params });

  const newState = {
    ...currentState,
    ...state,
    lastUpdatedOn: Temporal.Now.instant().toString(),
    channelCode: 'public', // Ensure channelCode remains 'public' regardless of input to maintain state integrity
  } satisfies PublicApplicationState;

  const sessionStore = getSessionStore();
  await sessionStore.set(new PublicApplicationStorageKey({ flowId: currentState.id }), newState);
  log.debug('Application session state saved', {
    [ATTR_CDCP_SESSION_KEY]: currentState.id,
    [ATTR_SESSION_ID]: sessionStore.sessionId,
  });
  return newState;
}

interface ClearStateArgs {
  params: ApplicationStateParams;
}

/**
 * Clears public application state.
 * @param args - The arguments.
 */
export async function clearPublicApplicationState({ params }: ClearStateArgs): Promise<void> {
  const log = createLogger('public-application-route-helpers/clearApplicationState');
  const { id } = await getPublicApplicationState({ params });
  const sessionStore = getSessionStore();
  await sessionStore.delete(new PublicApplicationStorageKey({ flowId: id }));
  log.debug('Application session state cleared', { [ATTR_CDCP_SESSION_KEY]: id, [ATTR_SESSION_ID]: sessionStore.sessionId });
}

interface StartArgs {
  applicationYear: BaseApplicationYearState;
}

/**
 * Starts application state.
 * @param args - The arguments.
 * @returns The initial application state.
 */
export async function startApplicationState({ applicationYear }: StartArgs): Promise<PublicApplicationState> {
  const log = createLogger('public-application-route-helpers/startApplicationState');

  const id = generateId();
  const initialState: PublicApplicationState = {
    id,
    channelCode: 'public',
    context: isWithinRenewalPeriod() ? 'renewal' : 'intake',
    lastUpdatedOn: Temporal.Now.instant().toString(),
    applicationYear,
    children: [],
  };

  const sessionStore = getSessionStore();
  await sessionStore.set(new PublicApplicationStorageKey({ flowId: id }), initialState);
  log.debug('Application session state started', { [ATTR_CDCP_SESSION_KEY]: id, [ATTR_SESSION_ID]: sessionStore.sessionId });
  return initialState;
}

/**
 * Gets the age category based on the given date string and application year. The reference date for age calculation
 * is determined by the application year, which allows for contextual age categorization.
 *
 * @param date - The date of birth as a string.
 * @param applicationYear - The application year data used to determine the reference date for age calculation.
 * @returns The age category as a string.
 */
export function getContextualAgeCategoryFromDate(date: string, applicationYear: Pick<BaseApplicationYearState, 'taxYear'>) {
  const referenceDate = getAgeCategoryReferenceDate(applicationYear);
  const age = getAgeFromDateString(date, referenceDate.toString());
  return getAgeCategoryFromAge(age);
}

export function isNewChildState(child: PublicApplicationChildState) {
  return !child.dentalInsurance || !child.information || !child.dentalBenefits;
}

export function getChildrenState<TState extends Pick<PublicApplicationState, 'children'>>(state: TState, includesNewChildState: boolean = false) {
  // oxfmt-ignore
  return includesNewChildState
    ? state.children
    : state.children.filter((child) => isNewChildState(child) === false);
}

/**
 * Extracts the input model and type of application from a combined string.
 *
 * @template S - A string in the format `${InputModelState}-${TypeOfApplicationState}`
 *
 * @returns An object containing `inputModel` and `typeOfApplication` if the input string is valid; otherwise, `never`.
 *
 * @example
 * ```typescript
 * type Result = ExtractStateFromApplicationFlow<'full-adult'>;
 * // Result is { inputModel: 'full'; typeOfApplication: 'adult' }
 * ```
 */
type ExtractStateFromApplicationFlow<S extends string> = S extends `${infer I}-${infer T}` //
  ? I extends PublicApplicationInputModelState
    ? T extends PublicApplicationTypeOfApplicationState
      ? { readonly inputModel: I; readonly typeOfApplication: T }
      : never
    : never
  : never;

/**
 * Validates the application flow based on the provided state and allowed flows.
 *
 * @template TAllowedFlows - A readonly array of allowed flow combinations in the format `${InputModelState}-${TypeOfApplicationState}`.
 *
 * @param state - The current public application state to validate.
 * @param params - The route parameters used for redirection if validation fails.
 * @param allowedFlows - An array of allowed flow combinations.
 *
 * @throws {RedirectDocument} If the input model or flow is not defined, or if the combination is not allowed.
 *
 * @example
 * ```typescript
 * validateApplicationFlow(state, params, ['full-adult', 'simplified-children']);
 * ```
 */
export function validateApplicationFlow<
  TState extends Pick<PublicApplicationState, 'inputModel' | 'typeOfApplication' | 'clientApplication' | 'id'>,
  TAllowedFlows extends ReadonlyArray<`${PublicApplicationInputModelState}-${PublicApplicationTypeOfApplicationState}`>,
>(state: TState, params: Params, allowedFlows: TAllowedFlows): asserts state is OmitStrict<TState, 'inputModel' | 'typeOfApplication'> & ExtractStateFromApplicationFlow<TAllowedFlows[number]> {
  const log = createLogger('public-application-route-helpers/validateApplicationFlow');

  const inputModel = state.inputModel;
  const type = state.typeOfApplication;

  if (!inputModel || !type) {
    const redirectUrl = getInitialApplicationFlowUrl('entry', params);
    log.debug('Input model or application type missing; redirecting to application entry', {
      [ATTR_URL_PATH]: redirectUrl,
      [ATTR_CDCP_APPLICATION_ID]: state.id,
    });
    throw redirectDocument(redirectUrl);
  }

  const flowKey = `${inputModel}-${type}` as const;

  if (!allowedFlows.includes(flowKey)) {
    const redirectUrl = getInitialApplicationFlowUrl(flowKey, params);
    log.debug('Application flow not allowed; redirecting to flow entry', {
      [ATTR_URL_PATH]: redirectUrl,
      [ATTR_CDCP_APPLICATION_ID]: state.id,
      [ATTR_CDCP_APPLICATION_FLOW]: flowKey,
      [ATTR_CDCP_APPLICATION_ALLOWED_FLOWS]: [...allowedFlows],
    });
    throw redirectDocument(redirectUrl);
  }

  if (inputModel === 'simplified' && state.clientApplication === undefined) {
    const redirectUrl = getInitialApplicationFlowUrl('entry', params);
    log.debug('Simplified application has no client application; redirecting to application entry', {
      [ATTR_URL_PATH]: redirectUrl,
      [ATTR_CDCP_APPLICATION_ID]: state.id,
    });
    throw redirectDocument(redirectUrl);
  }
}

export type ApplicationFlow = 'entry' | `${PublicApplicationInputModelState}-${PublicApplicationTypeOfApplicationState}`;

/**
 * Determines the initial URL path based on the input model and type of application.
 *
 * @param applicationFlow - Either 'entry' for initial entry point, or a combination of input model
 *                      and type of application in the format `${TypeOfApplicationState}-${TypeOfApplicationState}`
 * @param params - Route parameters used to generate the path, typically containing an application ID
 * @returns The URL path string for the corresponding input model and application type
 * @throws {Error} When an unknown applicationFlow value is provided
 */
export function getInitialApplicationFlowUrl(applicationFlow: ApplicationFlow, params: Params) {
  switch (applicationFlow) {
    case 'entry': {
      return getPathById('public/application/$id/eligibility-requirements', params);
    }

    case 'full-adult': {
      return getPathById('public/application/$id/full-adult/marital-status', params);
    }

    case 'full-children': {
      return getPathById('public/application/$id/full-children/parent-or-guardian', params);
    }

    case 'full-family': {
      return getPathById('public/application/$id/full-family/marital-status', params);
    }

    case 'full-delegate': {
      return getPathById('public/application/$id/application-delegate', params);
    }

    case 'simplified-adult': {
      return getPathById('public/application/$id/simplified-adult/contact-information', params);
    }

    case 'simplified-children': {
      return getPathById('public/application/$id/simplified-children/parent-or-guardian', params);
    }

    case 'simplified-family': {
      return getPathById('public/application/$id/simplified-family/contact-information', params);
    }

    case 'simplified-delegate': {
      return getPathById('public/application/$id/application-delegate', params);
    }

    default: {
      throw new Error(`Unknown applicationFlow value: [${applicationFlow}]`);
    }
  }
}

interface getSingleChildStateArgs {
  params: ApplicationStateParams & { childId: string };
}

/**
 * Loads single child state from public application state.
 * @param args - The arguments.
 * @returns The loaded child state.
 */
export async function getSingleChildState({ params }: getSingleChildStateArgs) {
  const log = createLogger('public-application-route-helpers/publicApplicationSingleChildState');
  const applicationState = await getPublicApplicationState({ params });
  const childId = params.childId;
  const childState = applicationState.children.find(({ id }) => id === childId);
  const sessionStore = getSessionStore();

  if (!childState) {
    log.debug('Public application child state not found', {
      [ATTR_CDCP_APPLICATION_ID]: applicationState.id,
      [ATTR_CDCP_APPLICATION_CHILD_ID]: childId,
      [ATTR_SESSION_ID]: sessionStore.sessionId,
    });
    throw data(null, { status: 404 });
  }

  const childNumber = applicationState.children.indexOf(childState) + 1;
  const isNew = isNewChildState(childState);

  return {
    ...childState,
    context: applicationState.context,
    childNumber,
    isNew,
  };
}

interface RemoveChildStateArgs {
  params: ApplicationStateParams;
  childId: string;
}

/**
 * Removes a single child from public application state and saves the updated state.
 * @param args - The arguments.
 * @returns Metadata about the removed child: its zero-based index, one-based number, and derived full name (if available).
 */
export async function removeChildState({ params, childId }: RemoveChildStateArgs) {
  const applicationState = await getPublicApplicationState({ params });
  const removedIndex = applicationState.children.findIndex((child) => child.id === childId);
  const removedChild = applicationState.children[removedIndex];
  const childName = removedChild?.information ? `${removedChild.information.firstName} ${removedChild.information.lastName}` : undefined;
  const children = applicationState.children.filter((child) => child.id !== childId);

  await savePublicApplicationState({ params, state: { children } });

  return { removedIndex, childNumber: removedIndex + 1, childName };
}

/**
 * Checks if the provided date falls within the configured renewal period.
 *
 * The renewal period is defined by the `RENEWAL_PERIOD_START_DATE` and
 * `RENEWAL_PERIOD_END_DATE` environment variables.
 *
 * @param date - The date to check. Defaults to the current date and time.
 * @returns `true` if the date is within the renewal period (inclusive); otherwise, `false`.
 */
export function isWithinRenewalPeriod(date: Temporal.Instant = Temporal.Now.instant()): boolean {
  const { RENEWAL_PERIOD_START_DATE, RENEWAL_PERIOD_END_DATE } = getEnv();
  const startDate = parseDateTimeString(RENEWAL_PERIOD_START_DATE);
  const endDate = parseDateTimeString(RENEWAL_PERIOD_END_DATE);
  const timestamp = date.round({ smallestUnit: 'millisecond', roundingMode: 'floor' });
  return Temporal.Instant.compare(timestamp, startDate) >= 0 && Temporal.Instant.compare(timestamp, endDate) <= 0;
}

/**
 * Determines whether the new or returning member section is available.
 *
 * The section is available only for intake applications after personal information is completed,
 * and when the applicant birth year is 2007 or later.
 *
 * @param state - The public application state containing the applicant date of birth and living independently answer.
 * @returns `true` when the section is available; otherwise, `false`.
 */
export function isNewOrReturningMember(state: PickDeep<PublicApplicationState, 'context' | 'applicantInformation.dateOfBirth'>): boolean {
  if (state.context !== 'intake') {
    return false;
  }

  if (state.applicantInformation?.dateOfBirth === undefined) {
    return false;
  }

  const yearOfBirth = parseDateString(state.applicantInformation.dateOfBirth).year;
  return yearOfBirth >= 2007;
}

export function shouldSkipNewOrReturningMember(state: PickDeep<PublicApplicationState, 'context' | 'applicantInformation.dateOfBirth' | 'livingIndependently'>): boolean {
  return !isNewOrReturningMember(state);
}

/**
 * get the member ID for full application based on the application context.
 *
 * - For 'intake' context: returns the new-or-returning member's `memberId` when the new-or-returning
 *   member section applies; otherwise returns `undefined`.
 * - For 'renewal' context: returns the applicant's `memberId` from
 *   `applicantInformation`.
 *
 * @param state - The public application state containing context, applicant information, and
 *                optional new-or-returning member info.
 * @returns The resolved member ID, or `undefined` if not available.
 */
export function getMemberIdForFullApplication(state: PickDeep<PublicApplicationState, 'context' | 'applicantInformation.dateOfBirth' | 'applicantInformation.memberId' | 'newOrReturningMember.memberId'>): string | undefined {
  if (state.context === 'intake') {
    return shouldSkipNewOrReturningMember(state) ? undefined : state.newOrReturningMember?.memberId;
  }

  return state.applicantInformation?.memberId;
}

/**
 * Returns the applicant's SIN for a public application.
 *
 * Public flows are always intake, so the SIN is always read from `state.applicantInformation`.
 */
export function getPublicApplicantSin(state: PickDeep<PublicApplicationState, 'applicantInformation.socialInsuranceNumber'>): string | undefined {
  return state.applicantInformation?.socialInsuranceNumber;
}

/**
 * Returns the partner's SIN for a public application,
 * or `undefined` if no partner information has been captured yet.
 */
export function getPublicPartnerSin(state: PickDeep<PublicApplicationState, 'partnerInformation.socialInsuranceNumber'>): string | undefined {
  return state.partnerInformation?.socialInsuranceNumber;
}

/**
 * Returns the SINs of all children in a public application.
 * Pass `excludeChildId` to omit a specific child (e.g. the child currently being edited).
 * Entries may be `undefined` for children that have not yet provided a SIN.
 */
export function getPublicChildrenSins(state: { readonly children: ReadonlyArray<PickDeep<ArrayElement<PublicApplicationState['children']>, 'id' | 'information.socialInsuranceNumber'>> }, excludeChildId?: string): ReadonlyArray<string | undefined> {
  return state.children.filter((child) => child.id !== excludeChildId).map((child) => child.information?.socialInsuranceNumber);
}
