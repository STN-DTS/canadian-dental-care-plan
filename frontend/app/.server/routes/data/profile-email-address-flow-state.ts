/**
 * Session-scoped email verification state. The contact context may be omitted;
 * communication-preference edits retain their preference fields for navigation.
 * Contains an email address and verification code; do not log its contents.
 */
export type ProfileEmailAddressFlowState = {
  readonly emailAddress: string;
  readonly verificationCode: string;
  readonly verificationAttempts: number;
} & (
  | {
      readonly context?: 'contact';
      readonly preferredLanguage?: undefined;
      readonly preferredMethodSunLife?: undefined;
      readonly preferredMethodGovernmentOfCanada?: undefined;
    }
  | {
      readonly context: 'communication-preferences';
      readonly preferredLanguage: string;
      readonly preferredMethodSunLife: string;
      readonly preferredMethodGovernmentOfCanada: string;
    }
);
