/**
 * Audit metadata. The opaque `userId` is admitted only for authentication events,
 * `ssoCorrelationId` only for `auth.session-created`, `letterId` only for `letters.pdf.get`,
 * and `applicationId` / `confirmationCode` only for application and renewal
 * confirmation events; other metadata is omitted rather than serialized.
 */
export type AuditDetails = Readonly<{
  applicationId?: string;
  confirmationCode?: string;
  letterId?: string;
  ssoCorrelationId?: string;
  userId?: string;
}>;
