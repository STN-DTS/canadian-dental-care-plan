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
export const openIdUserInfoPayloadSchema = z
  .object({
    sub: z.string().nonempty(),
    name: z.string().optional(),
    given_name: z.string().optional(),
    family_name: z.string().optional(),
    locale: z.string().optional(),
    email: z.string().optional(),
    email_verified: z.boolean().optional(),
    verified_claims: verifiedClaimsPayloadSchema.nullish(),
  })
  .transform(({ email, email_verified, family_name, given_name, locale, name, sub, verified_claims }) => ({
    sub,
    profile: {
      ...(email !== undefined && { email }),
      ...(email_verified !== undefined && { emailVerified: email_verified }),
      ...(family_name !== undefined && { familyName: family_name }),
      ...(given_name !== undefined && { givenName: given_name }),
      ...(locale !== undefined && { locale }),
      ...(name !== undefined && { name }),
    },
    ...(verified_claims != null && { verifiedClaims: verified_claims }),
  }));

export type OpenIdVerifiedClaims = Readonly<z.output<typeof verifiedClaimsPayloadSchema>>;
export type OpenIdUserInfoClaims = Readonly<z.output<typeof openIdUserInfoPayloadSchema>>;
export type OpenIdSelfAssertedProfileClaims = Readonly<OpenIdUserInfoClaims['profile']>;

/** Returns true when `verifiedClaims` confirm Canada Login ILoA2 proofing under `ca_gc_tf`. */
export function hasIloa2VerifiedClaims(claims: OpenIdUserInfoClaims): boolean {
  return claims.verifiedClaims?.trustFramework === ISAMS_VERIFIED_CLAIMS_TRUST_FRAMEWORK && claims.verifiedClaims.assuranceLevel === ISAMS_VERIFIED_CLAIMS_ASSURANCE_LEVEL;
}
