/**
 * Canonical Adobe Analytics area names for `data-gc-analytics-customclick`
 * attributes (`ESDC-EDSC:<Area>:<Specific English action> click`).
 *
 * Areas stay at the product/journey level; individual page context belongs in
 * the action segment (for example `Save - Phone number click`).
 */
export const CUSTOM_CLICK_ANALYTICS_AREA = {
  publicApplication: 'CDCP Online Application Form',
  publicApplicationEntry: 'CDCP Online Application Form-Entry',
  publicApplicationSpoke: 'CDCP Online Application Form-Spoke',
  publicApplicationIntakeAdult: 'CDCP Online Application Form-Intake_Adult',
  publicApplicationIntakeChild: 'CDCP Online Application Form-Intake_Child',
  publicApplicationIntakeFamily: 'CDCP Online Application Form-Intake_Family',
  publicApplicationRenewalAdult: 'CDCP Online Application Form-Renewal_Adult',
  publicApplicationRenewalChild: 'CDCP Online Application Form-Renewal_Child',
  publicApplicationRenewalFamily: 'CDCP Online Application Form-Renewal_Family',
  protectedApplication: 'CDCP Online Application Form-Protected',
  protectedApplicationEntry: 'CDCP Online Application Form-Protected-Entry',
  protectedApplicationSpoke: 'CDCP Online Application Form-Protected-Spoke',
  protectedApplicationIntakeAdult: 'CDCP Online Application Form-Protected-Intake_Adult',
  protectedApplicationIntakeChild: 'CDCP Online Application Form-Protected-Intake_Child',
  protectedApplicationIntakeFamily: 'CDCP Online Application Form-Protected-Intake_Family',
  protectedApplicationRenewalAdult: 'CDCP Online Application Form-Protected-Renewal_Adult',
  protectedApplicationRenewalChild: 'CDCP Online Application Form-Protected-Renewal_Child',
  protectedApplicationRenewalFamily: 'CDCP Online Application Form-Protected-Renewal_Family',
  protectedProfile: 'CDCP Applicant Profile-Protected',
  protectedDocuments: 'CDCP Applicant Documents-Protected',
  protectedLetters: 'CDCP Letters-Protected',
  publicStatusChecker: 'CDCP Status Checker',
} as const;

export type CustomClickAnalyticsArea = (typeof CUSTOM_CLICK_ANALYTICS_AREA)[keyof typeof CUSTOM_CLICK_ANALYTICS_AREA];

/**
 * Canonical Adobe Analytics area names for validation `error` events
 * (`ESDC-EDSC:<Area>:<fieldId1>|<fieldId2>`).
 */
export const VALIDATION_ERROR_ANALYTICS_AREA = {
  publicApplication: 'CDCP Online Application',
  protectedApplication: 'CDCP Online Application-Protected',
  protectedProfile: 'CDCP Applicant Profile-Protected',
  protectedDocuments: 'CDCP Applicant Documents-Protected',
  publicStatusChecker: 'CDCP Status Checker',
  publicStubLogin: 'CDCP Stub Login',
} as const;

export type ValidationErrorAnalyticsArea = (typeof VALIDATION_ERROR_ANALYTICS_AREA)[keyof typeof VALIDATION_ERROR_ANALYTICS_AREA];

/**
 * Union of all valid Adobe Analytics area identifiers across custom clicks and
 * validation error events.
 */
export type AnalyticsArea = CustomClickAnalyticsArea | ValidationErrorAnalyticsArea;
