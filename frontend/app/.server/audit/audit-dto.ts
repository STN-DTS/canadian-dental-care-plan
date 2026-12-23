/**
 * Audit metadata. The opaque `userId` is admitted only for authentication events,
 * `letterId` only for `letters.pdf.get`, and `applicationId` / `confirmationCode` only for
 * application and renewal confirmation events; other metadata is omitted rather than serialized.
 */
export type AuditDetails = Readonly<{
  applicationId?: string;
  confirmationCode?: string;
  letterId?: string;
  userId?: string;
}>;
