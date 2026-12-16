import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import {
  AUDIT_EVENT_APPLICATION_SUBMIT_CONFIRMED,
  AUDIT_EVENT_APPLICATION_SUBMIT_POST,
  AUDIT_EVENT_BENEFIT_RENEWAL_SUBMIT_CONFIRMED,
  AUDIT_EVENT_BENEFIT_RENEWAL_SUBMIT_POST,
  AUDIT_EVENT_PROTECTED_APPLICATION_SUBMIT_CONFIRMED,
  AUDIT_EVENT_PROTECTED_APPLICATION_SUBMIT_POST,
  AUDIT_EVENT_PROTECTED_RENEWAL_SUBMIT_CONFIRMED,
  AUDIT_EVENT_PROTECTED_RENEWAL_SUBMIT_POST,
} from '~/.server/audit/audit-event-ids';
import type { AuditService } from '~/.server/audit/audit-service';
import type { ServerConfig } from '~/.server/configs';
import type { BenefitApplicationDto, BenefitRenewalDto } from '~/.server/domain/dtos';
import type { BenefitApplicationDtoMapper, BenefitRenewalDtoMapper } from '~/.server/domain/mappers';
import type { BenefitApplicationRepository, BenefitRenewalRepository } from '~/.server/domain/repositories';
import { DefaultBenefitApplicationService } from '~/.server/domain/services/benefit-application-service';
import { DefaultBenefitRenewalService } from '~/.server/domain/services/benefit-renewal-service';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';

const applicationId = 'c48267e0-f11c-4624-bba2-3501b2c33aa1';
const confirmationCode = '2476124092174';

describe('benefit submission audit recording', () => {
  const logger = mock<Logger>();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(createLogger).mockReturnValue(logger);
  });

  it.each([
    ['public application', 'application', 'public', AUDIT_EVENT_APPLICATION_SUBMIT_POST, AUDIT_EVENT_APPLICATION_SUBMIT_CONFIRMED],
    ['protected application', 'application', 'protected', AUDIT_EVENT_PROTECTED_APPLICATION_SUBMIT_POST, AUDIT_EVENT_PROTECTED_APPLICATION_SUBMIT_CONFIRMED],
    ['public renewal', 'renewal', 'public', AUDIT_EVENT_BENEFIT_RENEWAL_SUBMIT_POST, AUDIT_EVENT_BENEFIT_RENEWAL_SUBMIT_CONFIRMED],
    ['protected renewal', 'renewal', 'protected', AUDIT_EVENT_PROTECTED_RENEWAL_SUBMIT_POST, AUDIT_EVENT_PROTECTED_RENEWAL_SUBMIT_CONFIRMED],
  ] as const)('%s audits submission before PP and confirmation with applicationId and confirmationCode after PP', async (_name, operation, channel, submitEventId, confirmedEventId) => {
    const auditService = mock<AuditService>();
    let result: string;

    if (operation === 'application') {
      const mapper = mock<BenefitApplicationDtoMapper>();
      mapper.mapBenefitApplicationResponseEntityToApplicationCode.mockReturnValue(confirmationCode);
      const service = new DefaultBenefitApplicationService(mapper, mock<BenefitApplicationRepository>(), auditService, mock<ServerConfig>());
      const request = mock<BenefitApplicationDto>({ applicationChannelCode: channel, applicationId });

      result = channel === 'public' ? await service.createPublicBenefitApplication(request) : await service.createProtectedBenefitApplication(request);
    } else {
      const mapper = mock<BenefitRenewalDtoMapper>();
      mapper.mapBenefitRenewalResponseEntityToApplicationCode.mockReturnValue(confirmationCode);
      const service = new DefaultBenefitRenewalService(mapper, mock<BenefitRenewalRepository>(), auditService, mock<ServerConfig>());
      const request = mock<BenefitRenewalDto>({ applicationChannelCode: channel, applicationId });

      result = channel === 'public' ? await service.createPublicBenefitRenewal(request) : await service.createProtectedBenefitRenewal(request);
    }

    expect(result).toBe(confirmationCode);
    expect(auditService.createAudit).toHaveBeenCalledTimes(2);
    expect(auditService.createAudit).toHaveBeenNthCalledWith(1, submitEventId);
    expect(auditService.createAudit).toHaveBeenNthCalledWith(2, confirmedEventId, { applicationId, confirmationCode });
    expect(logger.info).not.toHaveBeenCalled();
  });

  it('does not emit a confirmation audit when PP submission fails', async () => {
    const auditService = mock<AuditService>();
    const repository = mock<BenefitApplicationRepository>();
    const error = new Error('PP unavailable');
    repository.createBenefitApplication.mockRejectedValue(error);
    const service = new DefaultBenefitApplicationService(mock<BenefitApplicationDtoMapper>(), repository, auditService, mock<ServerConfig>());
    const request = mock<BenefitApplicationDto>({ applicationChannelCode: 'public', applicationId });

    await expect(service.createPublicBenefitApplication(request)).rejects.toBe(error);

    expect(auditService.createAudit).toHaveBeenCalledExactlyOnceWith(AUDIT_EVENT_APPLICATION_SUBMIT_POST);
    expect(logger.info).not.toHaveBeenCalled();
  });
});
