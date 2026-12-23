import type { Option } from 'effect';
import { inject, injectable } from 'inversify';

import { AUDIT_EVENT_APPLICATION_STATUS_BASIC_INFO_POST, AUDIT_EVENT_APPLICATION_STATUS_SIN_POST } from '~/.server/audit/audit-event-ids';
import type { AuditService } from '~/.server/audit/audit-service';
import { TYPES } from '~/.server/constants';
import type { ApplicationStatusBasicInfoRequestDto, ApplicationStatusSinRequestDto } from '~/.server/domain/dtos';
import type { ApplicationStatusDtoMapper } from '~/.server/domain/mappers';
import type { ApplicationStatusRepository } from '~/.server/domain/repositories';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { userLogAttributes } from '~/.server/logging/user-log-attributes';
import { Traced } from '~/.server/observability/decorator';

/**
 * A service that provides access to application status data.
 */
export interface ApplicationStatusService {
  /**
   * Finds the application status id for an applicant by basic info.
   *
   * @param applicationStatusBasicInfoRequestDto The basic info request dto.
   * @returns A Promise that resolves to the application status id if found, or `null` otherwise.
   */
  findApplicationStatusIdByBasicInfo(applicationStatusBasicInfoRequestDto: ApplicationStatusBasicInfoRequestDto): Promise<Option.Option<string>>;

  /**
   * Finds the application status id for an applicant by SIN.
   *
   * @param applicationStatusSinRequestDto The SIN request dto.
   * @returns A Promise that resolves to the application status id if found, or `null` otherwise.
   */
  findApplicationStatusIdBySin(applicationStatusSinRequestDto: ApplicationStatusSinRequestDto): Promise<Option.Option<string>>;
}

@injectable()
export class DefaultApplicationStatusService implements ApplicationStatusService {
  private readonly log: Logger;
  private readonly applicationStatusDtoMapper: ApplicationStatusDtoMapper;
  private readonly applicationStatusRepository: ApplicationStatusRepository;
  private readonly auditService: AuditService;

  constructor(
    @inject(TYPES.ApplicationStatusDtoMapper) applicationStatusDtoMapper: ApplicationStatusDtoMapper,
    @inject(TYPES.ApplicationStatusRepository) applicationStatusRepository: ApplicationStatusRepository,
    @inject(TYPES.AuditService) auditService: AuditService,
  ) {
    this.log = createLogger('DefaultApplicationStatusService');
    this.applicationStatusDtoMapper = applicationStatusDtoMapper;
    this.applicationStatusRepository = applicationStatusRepository;
    this.auditService = auditService;
    this.init();
  }

  private init(): void {
    this.log.debug('DefaultApplicationStatusService initiated.');
  }

  @Traced()
  async findApplicationStatusIdByBasicInfo(applicationStatusBasicInfoRequestDto: ApplicationStatusBasicInfoRequestDto): Promise<Option.Option<string>> {
    this.log.trace('Finding application status by basic info', userLogAttributes());

    this.auditService.createAudit(AUDIT_EVENT_APPLICATION_STATUS_BASIC_INFO_POST);

    const applicationStatusBasicInfoRequestEntity = this.applicationStatusDtoMapper.mapApplicationStatusBasicInfoRequestDtoToApplicationStatusBasicInfoRequestEntity(applicationStatusBasicInfoRequestDto);
    const applicationStatusEntity = await this.applicationStatusRepository.getApplicationStatusByBasicInfo(applicationStatusBasicInfoRequestEntity);
    const applicationStatusId = this.applicationStatusDtoMapper.mapApplicationStatusEntityToApplicationStatusId(applicationStatusEntity);

    this.log.trace('Application status lookup completed', userLogAttributes());
    return applicationStatusId;
  }

  @Traced()
  async findApplicationStatusIdBySin(applicationStatusSinRequestDto: ApplicationStatusSinRequestDto): Promise<Option.Option<string>> {
    this.log.trace('Finding application status by SIN', userLogAttributes());

    this.auditService.createAudit(AUDIT_EVENT_APPLICATION_STATUS_SIN_POST);

    const applicationStatusSinRequestEntity = this.applicationStatusDtoMapper.mapApplicationStatusSinRequestDtoToApplicationStatusSinRequestEntity(applicationStatusSinRequestDto);
    const applicationStatusEntity = await this.applicationStatusRepository.getApplicationStatusBySin(applicationStatusSinRequestEntity);
    const applicationStatusId = this.applicationStatusDtoMapper.mapApplicationStatusEntityToApplicationStatusId(applicationStatusEntity);

    this.log.trace('Application status lookup completed', userLogAttributes());
    return applicationStatusId;
  }
}
