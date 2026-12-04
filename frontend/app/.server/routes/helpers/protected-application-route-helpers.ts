import { data, redirect, redirectDocument } from 'react-router';
import type { Params } from 'react-router';

import { invariant } from '@dts-stn/invariant';
import { ATTR_URL_PATH } from '@opentelemetry/semantic-conventions';
// session.id is currently an incubating OpenTelemetry convention.
import { ATTR_SESSION_ID } from '@opentelemetry/semantic-conventions/incubating';
import { Option } from 'effect';
import type { ArrayElement, PickDeep, ReadonlyDeep } from 'type-fest';

import { getSessionStorages } from '~/.server/context/session-storages-context';
import type { ClientApplicationRenewalEligibleDto } from '~/.server/domain/dtos';
import { createLogger } from '~/.server/logging';
import {
  ATTR_CDCP_APPLICATION_ALLOWED_FLOWS,
  ATTR_CDCP_APPLICATION_CHILD_ID,
  ATTR_CDCP_APPLICATION_CONTEXT,
  ATTR_CDCP_APPLICATION_EXPECTED_CONTEXT,
  ATTR_CDCP_APPLICATION_FLOW,
  ATTR_CDCP_APPLICATION_ID,
  ATTR_CDCP_REDIRECT_TARGET,
  ATTR_CDCP_SESSION_KEY,
} from '~/.server/logging/log-attributes';
import { getUrl } from '~/.server/middlewares/context-storage';
import { countApplicationStateOutcome } from '~/.server/observability/application-state-metrics';
import { ProtectedApplicationStorageKey } from '~/.server/routes/data/session-storage-keys';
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

export type ProtectedApplicationStateSessionKey = `protected-application-flow-${string}`;

export type ProtectedApplicationState = ReadonlyDeep<{
  /**
   * The unique identifier for the protected application.
   */
  id: string;
  channelCode: ExtractStrict<BaseApplicationChannelCodeState, 'protected'>;
  context: BaseApplicationContextState;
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
  applicantClientIdsToRenew?: string[];
  newOrReturningMember?: {
    isNewOrReturningMember: boolean;
    memberId?: string;
  };
}>;

export type ProtectedApplicationApplicantInformationState = NonNullable<ProtectedApplicationState['applicantInformation']>;
export type ProtectedApplicationChildInformationState = NonNullable<ProtectedApplicationChildState['information']>;
export type ProtectedApplicationChildrenState = ProtectedApplicationState['children'];
export type ProtectedApplicationChildSinState = Pick<NonNullable<ProtectedApplicationChildState['information']>, 'hasSocialInsuranceNumber' | 'socialInsuranceNumber'>;
export type ProtectedApplicationChildState = ProtectedApplicationChildrenState[number];
export type ProtectedApplicationCommunicationPreferencesState = NonNullable<NonNullable<ProtectedApplicationState['communicationPreferences']>['value']>;
export type ProtectedApplicationContextState = ProtectedApplicationState['context'];
export type ProtectedApplicationDentalFederalBenefitsState = Pick<NonNullable<NonNullable<ProtectedApplicationState['dentalBenefits']>['value']>, 'federalSocialProgram' | 'hasFederalBenefits'>;
export type ProtectedApplicationDentalProvincialTerritorialBenefitsState = Pick<NonNullable<NonNullable<ProtectedApplicationState['dentalBenefits']>['value']>, 'hasProvincialTerritorialBenefits' | 'province' | 'provincialTerritorialSocialProgram'>;
export type ProtectedApplicationPartnerInformationState = NonNullable<ProtectedApplicationState['partnerInformation']>;
export type ProtectedApplicationTypeOfApplicationState = NonNullable<ProtectedApplicationState['typeOfApplication']>;
export type ProtectedApplicationNewOrReturningMemberState = NonNullable<ProtectedApplicationState['newOrReturningMember']>;

/**
 * Gets the protected application store for the current session.
 *
 * @returns The protected application store for the current session.
 */
function getSessionStore() {
  const sessionStorages = getSessionStorages();
  return sessionStorages.protectedApplication;
}

export type ApplicationStateParams = {
  id: string;
  lang: string;
};

interface LoadStateArgs {
  params: ApplicationStateParams;
}

function getConfirmationRouteUrl(state: Pick<ProtectedApplicationState, 'context' | 'typeOfApplication'>, params: ApplicationStateParams): string | undefined {
  if (!state.typeOfApplication || state.typeOfApplication === 'delegate') {
    return undefined;
  }

  return getPathById(`protected/application/$id/${state.context}-${state.typeOfApplication}/confirmation`, params);
}

/**
 * Gets protected application state.
 * @param args - The arguments.
 * @returns The protected application state.
 */
export async function getProtectedApplicationState({ params }: LoadStateArgs): Promise<ProtectedApplicationState> {
  const log = createLogger('protected-application-route-helpers/loadApplicationState');
  const locale = getLocaleFromParams(params);
  const cdcpWebsiteApplicationUrl = getCdcpWebsiteApplyUrl(locale);
  const sessionStore = getSessionStore();

  if (!params.id) {
    log.debug('Missing application flow ID; redirecting to CDCP application website', { [ATTR_SESSION_ID]: sessionStore.sessionId });
    throw redirectDocument(cdcpWebsiteApplicationUrl);
  }

  const stateOption = await sessionStore.find(new ProtectedApplicationStorageKey({ flowId: params.id }));

  if (Option.isNone(stateOption)) {
    countApplicationStateOutcome('protected', 'missing');
    log.debug('Application session state not found; redirecting to CDCP application website', {
      [ATTR_CDCP_SESSION_KEY]: params.id,
      [ATTR_SESSION_ID]: sessionStore.sessionId,
    });
    throw redirectDocument(cdcpWebsiteApplicationUrl);
  }

  const state = stateOption.value;

  // Validate channelCode to ensure the session state is consistent with protected application expectations
  const channelCode = state.channelCode as string | undefined;

  if (channelCode !== undefined && channelCode !== 'protected') {
    throwAppError('Protected session state has another channel.', ErrorCodes.APP_STATE_PROTECTED_CHANNEL_MISMATCH);
  }

  if (state.submissionInfo) {
    const { SESSION_EXPIRES_SECONDS } = getEnv();
    const submittedOn = parseDateTimeString(state.submissionInfo.submittedOn);

    if (Temporal.Instant.compare(Temporal.Now.instant(), submittedOn.add({ seconds: SESSION_EXPIRES_SECONDS })) >= 0) {
      await sessionStore.delete(new ProtectedApplicationStorageKey({ flowId: state.id }));
      countApplicationStateOutcome('protected', 'expired');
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
    // Default to 'protected' if channelCode is missing to maintain backward compatibility
    channelCode: channelCode ?? 'protected',
  };
}

interface SaveProtectedApplicationStateArgs {
  params: ApplicationStateParams;
  state: Partial<OmitStrict<ProtectedApplicationState, 'id' | 'lastUpdatedOn' | 'applicationYear' | 'context' | 'channelCode'>>;
}

/**
 * Saves protected application state.
 * @param args - The arguments.
 * @returns The new protected application state.
 */
export async function saveProtectedApplicationState({ params, state }: SaveProtectedApplicationStateArgs): Promise<ProtectedApplicationState> {
  const log = createLogger('protected-application-route-helpers/saveApplicationState');
  const currentState = await getProtectedApplicationState({ params });

  const newState = {
    ...currentState,
    ...state,
    lastUpdatedOn: Temporal.Now.instant().toString(),
    channelCode: 'protected', // Ensure channelCode remains 'protected' regardless of input to maintain state integrity
  } satisfies ProtectedApplicationState;

  const sessionStore = getSessionStore();
  await sessionStore.set(new ProtectedApplicationStorageKey({ flowId: currentState.id }), newState);
  log.debug('Application session state saved', { [ATTR_CDCP_SESSION_KEY]: currentState.id, [ATTR_SESSION_ID]: sessionStore.sessionId });
  return newState;
}

interface ClearStateArgs {
  params: ApplicationStateParams;
}

/**
 * Clears protected application state.
 * @param args - The arguments.
 */
export async function clearProtectedApplicationState({ params }: ClearStateArgs): Promise<void> {
  const log = createLogger('protected-application-route-helpers/clearApplicationState');
  const { id } = await getProtectedApplicationState({ params });
  const sessionStore = getSessionStore();
  await sessionStore.delete(new ProtectedApplicationStorageKey({ flowId: id }));
  log.debug('Application session state cleared', { [ATTR_CDCP_SESSION_KEY]: id, [ATTR_SESSION_ID]: sessionStore.sessionId });
}

interface StartProtectedApplicationStateArgs {
  /**
   * The application year data used to determine the application year. This is required to initialize the state
   */
  applicationYear: BaseApplicationYearState;

  /**
   * The client application data used to determine the input model for renewal applications. This should be
   * provided when starting a renewal application, and can be omitted for intake applications.
   */
  clientApplication?: ClientApplicationRenewalEligibleDto;
}

/**
 * Starts the application state by creating a new state object with the provided application year
 * and client application data, and storing it in the session. The function determines the application
 * context (intake or renewal) based on the current date and the defined renewal period, and
 * sets the input model accordingly.
 *
 * @param args - The arguments.
 * @returns The initialized protected application state.
 */
export async function startProtectedApplicationState({ applicationYear, clientApplication }: StartProtectedApplicationStateArgs): Promise<ProtectedApplicationState> {
  const id = generateId();
  const context = isWithinRenewalPeriod() ? 'renewal' : 'intake';

  // For renewal applications, client application data is required to initialize the state
  if (context === 'renewal' && !clientApplication) {
    throwAppError('Renewal start lacks client application.', ErrorCodes.APP_RENEWAL_PROTECTED_CLIENT_APPLICATION_MISSING);
  }

  // Create the initial state object
  const initialState = {
    id,
    channelCode: 'protected',
    context,
    lastUpdatedOn: Temporal.Now.instant().toString(),
    applicationYear,
    clientApplication,
    children: [],
  } satisfies ProtectedApplicationState;

  // Store the initial state in session storage
  await getSessionStore().set(new ProtectedApplicationStorageKey({ flowId: initialState.id }), initialState);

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

export function isNewChildState(child: ProtectedApplicationChildState) {
  return !child.dentalInsurance || !child.information || !child.dentalBenefits;
}

export function getChildrenState<TState extends Pick<ProtectedApplicationState, 'children'>>(state: TState, includesNewChildState: boolean = false) {
  // oxfmt-ignore
  return includesNewChildState
    ? state.children
    : state.children.filter((child) => isNewChildState(child) === false);
}

/**
 * Extracts the input model and type of application from a combined string.
 *
 * @template S - A string in the format `${ContextState}-${TypeOfApplicationState}`
 *
 * @returns An object containing `context` and `typeOfApplication` if the input string is valid; otherwise, `never`.
 *
 * @example
 * ```typescript
 * type Result = ExtractStateFromApplicationFlow<'intake-adult'>;
 * // Result is { context: 'intake'; typeOfApplication: 'adult' }
 * ```
 */
type ExtractStateFromApplicationFlow<S extends string> = S extends `${infer I}-${infer T}` //
  ? I extends ProtectedApplicationContextState
    ? T extends ProtectedApplicationTypeOfApplicationState
      ? { readonly context: I; readonly typeOfApplication: T }
      : never
    : never
  : never;

/**
 * Validates the application flow based on the provided state and allowed flows.
 *
 * @template TAllowedFlows - A readonly array of allowed flow combinations in the format `${InputModelState}-${TypeOfApplicationState}`.
 *
 * @param state - The current protected application state to validate.
 * @param params - The route parameters used for redirection if validation fails.
 * @param allowedFlows - An array of allowed flow combinations.
 *
 * @throws {RedirectDocument} If the input model or flow is not defined, or if the combination is not allowed.
 *
 * @example
 * ```typescript
 * validateApplicationFlow(state, params, ['intake-adult', 'renewal-children']);
 * ```
 */
export function validateApplicationFlow<
  TState extends Pick<ProtectedApplicationState, 'clientApplication' | 'context' | 'typeOfApplication' | 'id'>,
  TAllowedFlows extends ReadonlyArray<`${ProtectedApplicationContextState}-${ProtectedApplicationTypeOfApplicationState}`>,
>(state: TState, params: Params, allowedFlows: TAllowedFlows): asserts state is OmitStrict<TState, 'context' | 'typeOfApplication'> & ExtractStateFromApplicationFlow<TAllowedFlows[number]> {
  const log = createLogger('protected-application-route-helpers/validateApplicationFlow');

  const context = state.context;
  const type = state.typeOfApplication;

  if (!type) {
    const redirectUrl = getInitialApplicationFlowUrl('entry', params);
    log.debug('Application type missing; redirecting to application entry', {
      [ATTR_URL_PATH]: redirectUrl,
      [ATTR_CDCP_APPLICATION_ID]: state.id,
    });
    throw redirectDocument(redirectUrl);
  }

  const flowKey = `${context}-${type}` as const;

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

  if (context === 'renewal' && state.clientApplication === undefined) {
    const redirectUrl = getInitialApplicationFlowUrl('entry', params);
    log.debug('Renewal application has no client application; redirecting to application entry', {
      [ATTR_URL_PATH]: redirectUrl,
      [ATTR_CDCP_APPLICATION_ID]: state.id,
    });
    throw redirectDocument(redirectUrl);
  }
}

export type ApplicationFlow = 'entry' | `${ProtectedApplicationContextState}-${ProtectedApplicationTypeOfApplicationState}`;

/**
 * Determines the initial URL path based on the context and type of application.
 *
 * @param applicationFlow - Either 'entry' for initial entry point, or a combination of context
 *                      and type of application in the format `${ContextState}-${TypeOfApplicationState}`
 * @param params - Route parameters used to generate the path, typically containing an application ID
 * @returns The URL path string for the corresponding context and application type
 * @throws {Error} When an unknown applicationFlow value is provided
 */
export function getInitialApplicationFlowUrl(applicationFlow: ApplicationFlow, params: Params) {
  switch (applicationFlow) {
    case 'entry': {
      return getPathById('protected/application/$id/eligibility-requirements', params);
    }

    case 'intake-adult': {
      return getPathById('protected/application/$id/intake-adult/marital-status', params);
    }

    case 'intake-children': {
      return getPathById('protected/application/$id/intake-children/parent-or-guardian', params);
    }

    case 'intake-family': {
      return getPathById('protected/application/$id/intake-family/marital-status', params);
    }

    case 'intake-delegate': {
      return getPathById('protected/application/$id/application-delegate', params);
    }

    case 'renewal-adult': {
      return getPathById('protected/application/$id/renewal-adult/marital-status', params);
    }

    case 'renewal-children': {
      return getPathById('protected/application/$id/renewal-children/parent-or-guardian', params);
    }

    case 'renewal-family': {
      return getPathById('protected/application/$id/renewal-family/marital-status', params);
    }

    case 'renewal-delegate': {
      return getPathById('protected/application/$id/application-delegate', params);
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
 * Loads single child state from protected application state.
 * @param args - The arguments.
 * @returns The loaded child state.
 */
export async function getSingleChildState({ params }: getSingleChildStateArgs) {
  const log = createLogger('protected-application-route-helpers/ProtectedApplicationSingleChildState');
  const applicationState = await getProtectedApplicationState({ params });
  const childId = params.childId;
  const childState = applicationState.children.find(({ id }) => id === childId);

  if (!childState) {
    log.debug('Protected application child state not found', {
      [ATTR_CDCP_APPLICATION_ID]: applicationState.id,
      [ATTR_CDCP_APPLICATION_CHILD_ID]: childId,
      [ATTR_SESSION_ID]: getSessionStore().sessionId,
    });
    throw data(null, { status: 404 });
  }

  const childNumber = applicationState.children.indexOf(childState) + 1;
  const isNew = isNewChildState(childState);

  return {
    ...childState,
    childNumber,
    isNew,
  };
}

interface RemoveChildStateArgs {
  params: ApplicationStateParams;
  childId: string;
}

/**
 * Removes a single child from protected application state and saves the updated state.
 * @param args - The arguments.
 * @returns Metadata about the removed child: its zero-based index, one-based number, and derived full name (if available).
 */
export async function removeChildState({ params, childId }: RemoveChildStateArgs) {
  const applicationState = await getProtectedApplicationState({ params });
  const removedIndex = applicationState.children.findIndex((child) => child.id === childId);
  const removedChild = applicationState.children[removedIndex];
  const childName = removedChild?.information ? `${removedChild.information.firstName} ${removedChild.information.lastName}` : undefined;
  const children = applicationState.children.filter((child) => child.id !== childId);

  await saveProtectedApplicationState({ params, state: { children } });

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
 * Determines if the provided client ID corresponds to the primary applicant in the protected application state.
 *
 * @param state - The protected application state.
 * @param clientId - The ID of the client to check.
 * @returns `true` if the primary applicant is included in the renewal selection; otherwise, `false`.
 */
export function isPrimaryApplicant(state: ProtectedApplicationState, clientId: string): boolean {
  invariant(state.clientApplication, 'Expected clientApplication to be defined');
  return state.clientApplication.applicantInformation.clientId === clientId;
}

/**
 * Determines if the provided client ID corresponds to a child of the primary applicant in the protected application state.
 *
 * @param state - The protected application state.
 * @param clientId - The ID of the client to check.
 * @returns `true` if the client ID corresponds to a child of the primary applicant; otherwise, `false`.
 */
export function isPrimaryApplicantChild(state: ProtectedApplicationState, clientId: string): boolean {
  invariant(state.clientApplication, 'Expected clientApplication to be defined');
  return state.clientApplication.children.some((child) => child.information.clientId === clientId);
}

export function getTypeOfApplicationFromRenewalSelectionClientIds(state: ProtectedApplicationState, clientIds: string[]): ProtectedApplicationTypeOfApplicationState {
  invariant(state.clientApplication, 'Expected clientApplication to be defined');
  const hasPrimaryApplicant = clientIds.some((id) => isPrimaryApplicant(state, id));
  const hasDependent = clientIds.some((id) => isPrimaryApplicantChild(state, id));

  if (hasPrimaryApplicant && hasDependent) {
    return 'family';
  }

  if (hasPrimaryApplicant) {
    return 'adult';
  }

  if (hasDependent) {
    return 'children';
  }

  return 'delegate';
}

// Helper function to get value from either state or client application
export function getDeclaredChangeValueOrClientValue<T>(declaredChange: { hasChanged: boolean; value?: T } | undefined, clientValue: T | undefined): T | undefined {
  if (declaredChange?.hasChanged === true) {
    return declaredChange.value;
  }

  if (declaredChange?.hasChanged === false) {
    return clientValue;
  }

  return undefined;
}

/**
 * Validates if the protected application state context matches the expected context. If the context
 * does not match, it redirects to the initial application flow URL.
 */
export function validateProtectedApplicationContext<TState extends ProtectedApplicationState, TExpectedContext extends TState['context']>(
  state: TState,
  params: ApplicationStateParams,
  expectedContext: TExpectedContext,
): asserts state is TState & { readonly context: TExpectedContext } {
  if (state.context !== expectedContext) {
    const redirectUrl = getInitialApplicationFlowUrl('entry', params);
    const log = createLogger('protected-application-route-helpers/validateProtectedApplicationContext');
    log.debug('Application context does not match expected context; redirecting to application entry', {
      [ATTR_URL_PATH]: redirectUrl,
      [ATTR_CDCP_APPLICATION_ID]: state.id,
      [ATTR_CDCP_APPLICATION_CONTEXT]: state.context,
      [ATTR_CDCP_APPLICATION_EXPECTED_CONTEXT]: expectedContext,
    });
    throw redirectDocument(redirectUrl);
  }
}

/**
 * Determines whether the marital status state should be skipped in the application flow based on the
 * application input model and client application data.
 *
 * @param state - The protected application state containing the application input model and client application data.
 * @returns A boolean value indicating whether to skip the marital status state (true) or not (false). The marital
 * status state should be skipped if the application context is 'renewal' and the client application has a simplified
 * input model; otherwise, it should not be skipped.
 */
export function shouldSkipMaritalStatus(state: PickDeep<ProtectedApplicationState, 'context' | 'clientApplication.inputModel'>): boolean {
  if (state.context !== 'renewal') {
    return false;
  }

  if (state.clientApplication === undefined) {
    return false;
  }

  return state.clientApplication.inputModel === 'simplified';
}

/**
 * Determines whether the new or returning member section is available.
 *
 * The section is available only for intake applications after personal information is completed,
 * and when the applicant birth year is 2007 or later.
 *
 * @param state - The protected application state containing the applicant date of birth and living independently answer.
 * @returns `true` when the section is available; otherwise, `false`.
 */
export function isNewOrReturningMember(state: PickDeep<ProtectedApplicationState, 'context' | 'applicantInformation.dateOfBirth'>): boolean {
  if (state.context !== 'intake') {
    return false;
  }

  if (state.applicantInformation?.dateOfBirth === undefined) {
    return false;
  }

  const yearOfBirth = parseDateString(state.applicantInformation.dateOfBirth).year;
  return yearOfBirth >= 2007;
}

export function shouldSkipNewOrReturningMember(state: PickDeep<ProtectedApplicationState, 'context' | 'applicantInformation.dateOfBirth' | 'livingIndependently'>): boolean {
  return !isNewOrReturningMember(state);
}

/**
 * Returns the applicant's SIN for a protected application.
 *
 * In intake context the SIN is captured during the flow (`state.applicantInformation`).
 * In renewal context it comes from the pre-loaded client application record (`state.clientApplication`).
 */
export function getProtectedApplicantSin(state: PickDeep<ProtectedApplicationState, 'context' | 'applicantInformation.socialInsuranceNumber' | 'clientApplication.applicantInformation.socialInsuranceNumber'>): string | undefined {
  return state.context === 'renewal' ? state.clientApplication?.applicantInformation.socialInsuranceNumber : state.applicantInformation?.socialInsuranceNumber;
}

/**
 * Returns the partner's SIN for a protected application,
 * or `undefined` if no partner information has been captured yet.
 */
export function getProtectedPartnerSin(state: PickDeep<ProtectedApplicationState, 'partnerInformation.socialInsuranceNumber'>): string | undefined {
  return state.partnerInformation?.socialInsuranceNumber;
}

/**
 * Returns the SINs of all children in a protected application.
 * Pass `excludeChildId` to omit a specific child (e.g. the child currently being edited).
 * Entries may be `undefined` for children that have not yet provided a SIN.
 */
export function getProtectedChildrenSins(state: { readonly children: ReadonlyArray<PickDeep<ArrayElement<ProtectedApplicationState['children']>, 'id' | 'information.socialInsuranceNumber'>> }, excludeChildId?: string): ReadonlyArray<string | undefined> {
  return state.children.filter((child) => child.id !== excludeChildId).map((child) => child.information?.socialInsuranceNumber);
}
