/**
 * Stable audit action identifiers, not OpenTelemetry event names.
 * Keep this module limited to audit ID constants; its exports define AuditEventId.
 */
export const AUDIT_EVENT_APPLICATION_STATUS_BASIC_INFO_POST = 'application-status.basic-info.post';
export const AUDIT_EVENT_APPLICATION_STATUS_SIN_POST = 'application-status.sin.post';
export const AUDIT_EVENT_APPLICATION_SUBMIT_CONFIRMED = 'application-submit.confirmed';
export const AUDIT_EVENT_AUTH_BACKCHANNEL_LOGOUT = 'auth.backchannel-logout';
export const AUDIT_EVENT_AUTH_SESSION_CREATED = 'auth.session-created';
export const AUDIT_EVENT_AUTH_SESSION_DESTROYED = 'auth.session-destroyed';
export const AUDIT_EVENT_BENEFIT_RENEWAL_SUBMIT_CONFIRMED = 'benefit-renewal-submit.confirmed';
export const AUDIT_EVENT_CLIENT_APPLICATION_RENEWAL_ELIGIBILITY_BASIC_INFO_AND_SIN_GET = 'client-application-renewal-eligibility.basic-info-and-sin.get';
export const AUDIT_EVENT_CLIENT_APPLICATION_RENEWAL_ELIGIBILITY_SIN_GET = 'client-application-renewal-eligibility.sin.get';
export const AUDIT_EVENT_CLIENT_APPLICATION_BASIC_INFO_GET = 'client-application.basic-info.get';
export const AUDIT_EVENT_CLIENT_APPLICATION_SIN_GET = 'client-application.sin.get';
export const AUDIT_EVENT_CLIENT_ELIGIBILITY_NUMBER_GET = 'client-eligibility.number.get';
export const AUDIT_EVENT_DOCUMENT_UPLOAD_SCAN = 'document-upload.scan';
export const AUDIT_EVENT_DOCUMENT_UPLOAD_UPLOAD = 'document-upload.upload';
export const AUDIT_EVENT_EVIDENTIARY_DOCUMENTS_GET = 'evidentiary-documents.get';
export const AUDIT_EVENT_EVIDENTIARY_DOCUMENTS_METADATA_CREATE = 'evidentiary-documents.metadata.create';
export const AUDIT_EVENT_LETTERS_GET = 'letters.get';
export const AUDIT_EVENT_LETTERS_PDF_GET = 'letters.pdf.get';
export const AUDIT_EVENT_PROFILE_ADDRESSES_UPDATE = 'profile.addresses.update';
export const AUDIT_EVENT_PROFILE_COMMUNICATION_PREFERENCES_UPDATE = 'profile.communication-preferences.update';
export const AUDIT_EVENT_PROFILE_DENTAL_BENEFITS_UPDATE = 'profile.dental-benefits.update';
export const AUDIT_EVENT_PROFILE_EMAIL_ADDRESS_UPDATE = 'profile.email-address.update';
export const AUDIT_EVENT_PROFILE_PHONE_NUMBERS_UPDATE = 'profile.phone-numbers.update';
export const AUDIT_EVENT_PROTECTED_APPLICATION_SUBMIT_CONFIRMED = 'protected-application-submit.confirmed';
export const AUDIT_EVENT_PROTECTED_RENEWAL_SUBMIT_CONFIRMED = 'protected-renewal-submit.confirmed';
export const AUDIT_EVENT_VERIFICATION_CODE_EMAIL_POST = 'verification-code-email.post';
