import { ATTR_ERROR_TYPE, ATTR_OTEL_EVENT_NAME } from '@opentelemetry/semantic-conventions';
import { inject, injectable, optional } from 'inversify';
import { isProxy } from 'node:util/types';

import type { AuditDetails } from '~/.server/audit/audit-dto';
import * as auditEventIds from '~/.server/audit/audit-event-ids';
import { isValidSsoCorrelationId } from '~/.server/auth/auth-provider-config-utils';
import { TYPES } from '~/.server/constants';
import type { UserContext } from '~/.server/context/user-context';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { ATTR_CDCP_APPLICATION_CONFIRMATION_CODE, ATTR_CDCP_APPLICATION_ID, ATTR_CDCP_AUDIT_EVENT_ID, ATTR_CDCP_AUTH_SSO_CORRELATION_ID, ATTR_CDCP_LETTER_ID, ATTR_CDCP_USER_ID } from '~/.server/logging/log-attributes';
import { maskApplicationConfirmationCode } from '~/.server/logging/mask-application-confirmation-code';
import { isValidId } from '~/utils/id-utils';

export interface AuditService {
  /**
   * Creates an audit log entry for a given event.
   *
   * Authentication events may provide the ID token subject as the actor, and
   * `auth.session-created` may include an opaque iSAMS `ssoCorrelationId`. Otherwise,
   * the actor is the authenticated request user, or `anonymous` when there is none.
   *
   * @param eventId A code-defined audit action identifier
   * @param auditDetails An opaque `userId` for authentication events, `ssoCorrelationId` for `auth.session-created`, `letterId` for `letters.pdf.get`, or `applicationId` / `confirmationCode` for submission confirmation events
   */
  createAudit(eventId: AuditEventId, auditDetails?: AuditDetails): void;
}

export type AuditEventId = (typeof auditEventIds)[keyof typeof auditEventIds];

const ANONYMOUS_ACTOR = 'anonymous';

type AuditDetailProjection = {
  attributes: Record<string, string>;
  actor: string | null | undefined;
};

type AuditDetailRule = {
  events: ReadonlySet<string>;
  project: (value: unknown, result: AuditDetailProjection) => boolean;
};

const AUTH_AUDIT_EVENTS: ReadonlySet<string> = new Set([auditEventIds.AUDIT_EVENT_AUTH_BACKCHANNEL_LOGOUT, auditEventIds.AUDIT_EVENT_AUTH_SESSION_CREATED, auditEventIds.AUDIT_EVENT_AUTH_SESSION_DESTROYED]);
const AUTH_SESSION_CREATED_AUDIT_EVENTS: ReadonlySet<string> = new Set([auditEventIds.AUDIT_EVENT_AUTH_SESSION_CREATED]);
const PDF_AUDIT_EVENTS: ReadonlySet<string> = new Set([auditEventIds.AUDIT_EVENT_LETTERS_PDF_GET]);
const CONFIRMATION_AUDIT_EVENTS: ReadonlySet<string> = new Set([
  auditEventIds.AUDIT_EVENT_APPLICATION_SUBMIT_CONFIRMED,
  auditEventIds.AUDIT_EVENT_PROTECTED_APPLICATION_SUBMIT_CONFIRMED,
  auditEventIds.AUDIT_EVENT_BENEFIT_RENEWAL_SUBMIT_CONFIRMED,
  auditEventIds.AUDIT_EVENT_PROTECTED_RENEWAL_SUBMIT_CONFIRMED,
]);

const AUDIT_DETAIL_RULES: ReadonlyMap<string, AuditDetailRule> = new Map([
  [
    'userId',
    {
      events: AUTH_AUDIT_EVENTS,
      project: (value, result) => {
        if (!isAdmissibleIdentifier(value)) {
          result.actor = null;
          return false;
        }

        result.actor = value;
        return true;
      },
    },
  ],
  [
    'ssoCorrelationId',
    {
      events: AUTH_SESSION_CREATED_AUDIT_EVENTS,
      project: (value, result) => {
        if (!isValidSsoCorrelationId(value)) {
          return false;
        }

        result.attributes[ATTR_CDCP_AUTH_SSO_CORRELATION_ID] = value;
        return true;
      },
    },
  ],
  [
    'letterId',
    {
      events: PDF_AUDIT_EVENTS,
      project: (value, result) => {
        if (!isAdmissibleIdentifier(value)) {
          return false;
        }

        result.attributes[ATTR_CDCP_LETTER_ID] = value;
        return true;
      },
    },
  ],
  [
    'applicationId',
    {
      events: CONFIRMATION_AUDIT_EVENTS,
      project: (value, result) => {
        if (!isAdmissibleApplicationId(value)) {
          return false;
        }

        result.attributes[ATTR_CDCP_APPLICATION_ID] = value;
        return true;
      },
    },
  ],
  [
    'confirmationCode',
    {
      events: CONFIRMATION_AUDIT_EVENTS,
      project: (value, result) => {
        if (!isAdmissibleConfirmationCode(value)) {
          return false;
        }

        result.attributes[ATTR_CDCP_APPLICATION_CONFIRMATION_CODE] = maskApplicationConfirmationCode(value);
        return true;
      },
    },
  ],
]);

@injectable()
export class DefaultAuditService implements AuditService {
  private readonly log: Logger;
  private readonly user?: UserContext;

  constructor(@inject(TYPES.AuthUser) @optional() user?: UserContext) {
    this.log = createLogger('DefaultAuditService');
    this.user = user;
    this.init();
  }

  private init(): void {
    this.log.debug('DefaultAuditService initiated.');
  }

  createAudit(eventId: AuditEventId, auditDetails?: AuditDetails): void {
    if (typeof eventId !== 'string' || !/^[a-z][a-z0-9.-]{0,127}$/.test(eventId)) {
      this.log.error(new Error('Audit record rejected because its action identifier is invalid'), { [ATTR_ERROR_TYPE]: 'audit_event_invalid' });
      return;
    }

    const { attributes, actor: suppliedActor } = this.projectAuditDetails(eventId, auditDetails);
    const actor = suppliedActor === undefined ? this.resolveActor() : suppliedActor;

    if (actor !== undefined && actor !== null) {
      attributes[ATTR_CDCP_USER_ID] = actor;
    }

    this.log.audit('Audit event recorded', {
      [ATTR_OTEL_EVENT_NAME]: 'cdcp.audit.recorded',
      [ATTR_CDCP_AUDIT_EVENT_ID]: eventId,
      ...attributes,
    });
  }

  /**
   * Resolves the audit actor from the injected request user, or `anonymous` when there is none.
   * Returns `undefined`, and warns, when the user identifier is not admissible.
   */
  private resolveActor(): string | undefined {
    const { user } = this;

    if (user === undefined) {
      return ANONYMOUS_ACTOR;
    }

    if (isAdmissibleIdentifier(user.id)) {
      return user.id;
    }

    this.log.warn('Unapproved audit actor omitted', { [ATTR_ERROR_TYPE]: 'audit_metadata_rejected' });
    return undefined;
  }

  /**
   * Projects caller metadata onto approved audit attributes, omitting anything else.
   * An absent actor falls back to request context; a rejected actor is null.
   */
  private projectAuditDetails(eventId: string, auditDetails: unknown): AuditDetailProjection {
    const result: AuditDetailProjection = { attributes: {}, actor: undefined };

    if (auditDetails === undefined) {
      return result;
    }

    if (typeof auditDetails !== 'object' || auditDetails === null || isProxy(auditDetails)) {
      this.log.warn('Unapproved audit metadata omitted', { [ATTR_ERROR_TYPE]: 'audit_metadata_rejected' });
      return result;
    }

    let rejected = false;

    for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(auditDetails))) {
      const rule = AUDIT_DETAIL_RULES.get(key);

      if (!rule?.events.has(eventId) || !('value' in descriptor)) {
        rejected = true;
        continue;
      }

      if (descriptor.value !== undefined && !rule.project(descriptor.value, result)) {
        rejected = true;
      }
    }

    if (rejected) {
      this.log.warn('Unapproved audit metadata omitted', { [ATTR_ERROR_TYPE]: 'audit_metadata_rejected' });
    }

    return result;
  }
}

function isAdmissibleIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9._:-]{1,255}$/.test(value) && !/^\d{3}[-.]?\d{3}[-.]?\d{3}$/.test(value);
}

function isAdmissibleApplicationId(value: unknown): value is string {
  return typeof value === 'string' && isValidId(value);
}

function isAdmissibleConfirmationCode(value: unknown): value is string {
  if (typeof value !== 'string' || !/^[0-9-]{1,64}$/.test(value) || !/\d/.test(value)) {
    return false;
  }

  return value.replaceAll('-', '').length !== 9;
}
