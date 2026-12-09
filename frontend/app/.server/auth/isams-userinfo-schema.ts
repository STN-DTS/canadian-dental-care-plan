import * as z from 'zod';

import { isValidDateString } from '~/utils/date-utils';

/** Trust framework and assurance level emitted by Canada Login ILoA2 identity proofing (WP-02-M4b Section 8.0.5.1). */
const ISAMS_VERIFIED_CLAIMS_TRUST_FRAMEWORK = 'ca_gc_tf';
const ISAMS_VERIFIED_CLAIMS_ASSURANCE_LEVEL = 'ILoA2';
const ISO_CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/;

const verifiedClaimsPayloadSchema = z
  .object({
    trust_framework: z.string().trim().nonempty(),
    assurance_level: z.string().trim().nonempty(),
    given_name: z.string().optional(),
    family_name: z.string().optional(),
    birthdate: z
      .string()
      .refine((value) => ISO_CALENDAR_DATE.test(value) && isValidDateString(value).valid, { error: 'Invalid ISO calendar date' })
      .optional(),
  })
  .transform(({ assurance_level, birthdate, family_name, given_name, trust_framework }) => ({
    assuranceLevel: assurance_level,
    trustFramework: trust_framework,
    ...(birthdate !== undefined && { birthdate }),
    ...(family_name !== undefined && { familyName: family_name }),
    ...(given_name !== undefined && { givenName: given_name }),
  }));

/** Validates raw UserInfo JSON claims and separates self-asserted `profile` claims from proofed `verifiedClaims`. */
export const isamsUserInfoPayloadSchema = z
  .object({
    sub: z.string().nonempty(),
    name: z.string().optional(),
    given_name: z.string().optional(),
    family_name: z.string().optional(),
    locale: z.string().optional(),
    email: z.string().optional(),
    email_verified: z.boolean().optional(),
    sso_correlation_id: z.unknown().optional(),
    verified_claims: verifiedClaimsPayloadSchema.nullish(),
  })
  .transform(({ email, email_verified, family_name, given_name, locale, name, sso_correlation_id, sub, verified_claims }) => ({
    sub,
    profile: {
      ...(email !== undefined && { email }),
      ...(email_verified !== undefined && { emailVerified: email_verified }),
      ...(family_name !== undefined && { familyName: family_name }),
      ...(given_name !== undefined && { givenName: given_name }),
      ...(locale !== undefined && { locale }),
      ...(name !== undefined && { name }),
    },
    ...(typeof sso_correlation_id === 'string' && { ssoCorrelationId: sso_correlation_id }),
    ...(verified_claims != null && { verifiedClaims: verified_claims }),
  }));

export type IsamsVerifiedClaims = Readonly<z.output<typeof verifiedClaimsPayloadSchema>>;
export type IsamsUserInfoClaims = Readonly<z.output<typeof isamsUserInfoPayloadSchema>>;
export type IsamsSelfAssertedProfileClaims = Readonly<IsamsUserInfoClaims['profile']>;

/** Returns true when `verifiedClaims` confirm Canada Login ILoA2 proofing under `ca_gc_tf`. */
export function hasIloa2VerifiedClaims(claims: IsamsUserInfoClaims): boolean {
  return claims.verifiedClaims?.trustFramework === ISAMS_VERIFIED_CLAIMS_TRUST_FRAMEWORK && claims.verifiedClaims.assuranceLevel === ISAMS_VERIFIED_CLAIMS_ASSURANCE_LEVEL;
}
