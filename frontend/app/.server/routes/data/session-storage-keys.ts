import { Data } from 'effect';

import { cacheKey } from '~/.server/caching/cache';

const DEFAULT_APPLICATION_YEAR_KEY = 'default';

/** Contract implemented by all typed session storage keys. */
export interface SessionStorageKey {
  readonly _tag: string;
  toStorageKey(): string;
}

/** Key for per-client appeal upload eligibility session storage. */
export class AppealUploadEligibilityStorageKey
  extends Data.TaggedClass('AppealUploadEligibilityStorageKey')<{
    readonly clientNumber: string;
  }>
  implements SessionStorageKey
{
  toStorageKey(): string {
    return cacheKey(this.clientNumber);
  }
}

/** Key for client application session storage, optionally scoped to an application year. */
export class ClientApplicationStorageKey
  extends Data.TaggedClass('ClientApplicationStorageKey')<{
    readonly applicationYearId?: string;
  }>
  implements SessionStorageKey
{
  static readonly default = new ClientApplicationStorageKey({});

  toStorageKey(): string {
    return this.applicationYearId ?? DEFAULT_APPLICATION_YEAR_KEY;
  }
}

/** Key for per-session client eligibility storage, normalized to sorted distinct client numbers. */
export class ClientEligibilityStorageKey
  extends Data.TaggedClass('ClientEligibilityStorageKey')<{
    readonly clientNumbers: ReadonlyArray<string>;
  }>
  implements SessionStorageKey
{
  constructor(args: { readonly clientNumbers: string | ReadonlyArray<string> }) {
    const normalized = [...new Set(typeof args.clientNumbers === 'string' ? [args.clientNumbers] : args.clientNumbers)].toSorted();
    super({ clientNumbers: normalized });
  }

  toStorageKey(): string {
    return cacheKey(this.clientNumbers);
  }
}

/** Key for document upload flow session storage. */
export class DocumentUploadStorageKey
  extends Data.TaggedClass('DocumentUploadStorageKey')<{
    readonly flowId: string;
  }>
  implements SessionStorageKey
{
  toStorageKey(): string {
    return this.flowId;
  }
}

/** Key for protected application flow session storage. */
export class ProtectedApplicationStorageKey
  extends Data.TaggedClass('ProtectedApplicationStorageKey')<{
    readonly flowId: string;
  }>
  implements SessionStorageKey
{
  toStorageKey(): string {
    return this.flowId;
  }
}

/** Key for public application flow session storage. */
export class PublicApplicationStorageKey
  extends Data.TaggedClass('PublicApplicationStorageKey')<{
    readonly flowId: string;
  }>
  implements SessionStorageKey
{
  toStorageKey(): string {
    return this.flowId;
  }
}

/** Key for status check flow session storage. */
export class StatusStorageKey
  extends Data.TaggedClass('StatusStorageKey')<{
    readonly flowId: string;
  }>
  implements SessionStorageKey
{
  toStorageKey(): string {
    return this.flowId;
  }
}
