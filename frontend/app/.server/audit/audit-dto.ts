/**
 * Audit metadata. The opaque `userId` is admitted only for authentication events,
 * `ssoCorrelationId` only for `auth.session-created`, and `letterId` only for
 * `pdf.get`; other metadata is omitted rather than serialized.
 */
export type AuditDetails = Readonly<{
  letterId?: string;
  ssoCorrelationId?: string;
  userId?: string;
}>;
