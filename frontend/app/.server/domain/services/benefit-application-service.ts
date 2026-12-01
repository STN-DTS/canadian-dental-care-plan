import { ATTR_ERROR_TYPE } from '@opentelemetry/semantic-conventions';
import { inject, injectable, optional } from 'inversify';

import { AUDIT_EVENT_APPLICATION_SUBMIT_POST, AUDIT_EVENT_PROTECTED_APPLICATION_SUBMIT_POST } from '~/.server/audit/audit-event-ids';
import type { AuditService } from '~/.server/audit/audit-service';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import type { RedisService } from '~/.server/data/redis/redis-service';
import type { BenefitApplicationDto } from '~/.server/domain/dtos';
import type { BenefitApplicationDtoMapper } from '~/.server/domain/mappers';
import type { BenefitApplicationRepository } from '~/.server/domain/repositories';
import { KILLSWITCH_KEY } from '~/.server/domain/services';
import type { Logger } from '~/.server/logging';
import { createLogger, maskApplicationConfirmationCode } from '~/.server/logging';
import { ATTR_CDCP_APPLICATION_CHANNEL, ATTR_CDCP_APPLICATION_CONFIRMATION_CODE } from '~/.server/logging/log-attributes';
import { userLogAttributes } from '~/.server/logging/user-log-attributes';
import { Traced } from '~/.server/observability/decorator';
import { throwAppError } from '~/.server/utils/error-utils';
import { ErrorCodes } from '~/errors/error-codes';
import { isUpstreamRateLimitedError } from '~/errors/error-predicates';

export interface BenefitApplicationService {
  /**
   * Submits a public benefit application request.
   *
   * @param benefitApplicationSubmissionDto The public benefit application request and application flow ID.
   * @returns A Promise that resolves to the benefit application code
   */
  createPublicBenefitApplication(benefitApplicationSubmissionDto: BenefitApplicationDto): Promise<string>;

  /**
   * Submits a protected benefit application request.
   *
   * @param protectedBenefitApplicationSubmissionDto The protected benefit application request and application flow ID.
   * @returns A Promise that resolves to the benefit application code
   */
  createProtectedBenefitApplication(protectedBenefitApplicationSubmissionDto: BenefitApplicationDto): Promise<string>;
}

@injectable()
export class DefaultBenefitApplicationService implements BenefitApplicationService {
  private readonly log: Logger;
  private readonly benefitApplicationDtoMapper: BenefitApplicationDtoMapper;
  private readonly benefitApplicationRepository: BenefitApplicationRepository;
  private readonly auditService: AuditService;
  private readonly serverConfig: ServerConfig;

  // TODO :: GjB :: the redis service is temporary.. it should be removed when HTTP429 mitigation is removed
  private readonly redisService?: RedisService;

  constructor(
    @inject(TYPES.BenefitApplicationDtoMapper) benefitApplicationDtoMapper: BenefitApplicationDtoMapper,
    @inject(TYPES.BenefitApplicationRepository) benefitApplicationRepository: BenefitApplicationRepository,
    @inject(TYPES.AuditService) auditService: AuditService,
    @inject(TYPES.ServerConfig) serverConfig: ServerConfig,
    @inject(TYPES.RedisService) @optional() redisService?: RedisService,
  ) {
    this.log = createLogger('DefaultBenefitApplicationService');
    this.benefitApplicationDtoMapper = benefitApplicationDtoMapper;
    this.benefitApplicationRepository = benefitApplicationRepository;
    this.auditService = auditService;
    this.serverConfig = serverConfig;

    // TODO :: GjB :: the redis service is temporary.. it should be removed when HTTP429 mitigation is removed
    this.redisService = redisService;

    this.init();
  }

  private init(): void {
    this.log.debug('DefaultBenefitApplicationService initiated.');
  }

  @Traced()
  async createPublicBenefitApplication(benefitApplicationSubmissionDto: BenefitApplicationDto): Promise<string> {
    this.log.trace('Creating public benefit application', userLogAttributes());

    const killswitchEngaged = await this.redisService?.get(KILLSWITCH_KEY);

    if (killswitchEngaged) {
      throwAppError('Request to create public benefit application is unavailable (killswitch engaged)', ErrorCodes.APP_SUBM_PUBLIC_APPLICATION_KILLSWITCH_ENGAGED);
    }

    if (benefitApplicationSubmissionDto.applicationChannelCode !== 'public') {
      throwAppError('Invalid application channel code', ErrorCodes.APP_SUBM_PUBLIC_APPLICATION_CHANNEL_INVALID);
    }

    this.auditService.createAudit(AUDIT_EVENT_APPLICATION_SUBMIT_POST);

    try {
      const benefitApplicationRequestEntity = this.benefitApplicationDtoMapper.mapBenefitApplicationDtoToBenefitApplicationRequestEntity(benefitApplicationSubmissionDto);
      const benefitApplicationSubmissionEntity = { ...benefitApplicationRequestEntity, applicationId: benefitApplicationSubmissionDto.applicationId };
      const benefitApplicationResponseEntity = await this.benefitApplicationRepository.createBenefitApplication(benefitApplicationSubmissionEntity);
      const applicationCode = this.benefitApplicationDtoMapper.mapBenefitApplicationResponseEntityToApplicationCode(benefitApplicationResponseEntity);

      this.log.info('Benefit application confirmation received', {
        [ATTR_CDCP_APPLICATION_CONFIRMATION_CODE]: maskApplicationConfirmationCode(applicationCode),
        [ATTR_CDCP_APPLICATION_CHANNEL]: 'public',
        ...userLogAttributes(),
      });
      return applicationCode;
    } catch (error) {
      if (isUpstreamRateLimitedError(error)) {
        this.log.error(error, { [ATTR_ERROR_TYPE]: 'upstream_rate_limited' });
        await this.redisService?.set(KILLSWITCH_KEY, true, this.serverConfig.APPLICATION_KILLSWITCH_TTL_SECONDS);
      }

      throw error;
    }
  }

  @Traced()
  async createProtectedBenefitApplication(protectedBenefitApplicationSubmissionDto: BenefitApplicationDto): Promise<string> {
    this.log.trace('Creating protected benefit application', userLogAttributes());

    const killswitchEngaged = await this.redisService?.get(KILLSWITCH_KEY);

    if (killswitchEngaged) {
      throwAppError('Request to create protected benefit application is unavailable (killswitch engaged)', ErrorCodes.APP_SUBM_PROTECTED_APPLICATION_KILLSWITCH_ENGAGED);
    }

    if (protectedBenefitApplicationSubmissionDto.applicationChannelCode !== 'protected') {
      throwAppError('Invalid application channel code', ErrorCodes.APP_SUBM_PROTECTED_APPLICATION_CHANNEL_INVALID);
    }

    this.auditService.createAudit(AUDIT_EVENT_PROTECTED_APPLICATION_SUBMIT_POST);

    const protectedBenefitApplicationRequestEntity = this.benefitApplicationDtoMapper.mapBenefitApplicationDtoToBenefitApplicationRequestEntity(protectedBenefitApplicationSubmissionDto);
    const protectedBenefitApplicationSubmissionEntity = { ...protectedBenefitApplicationRequestEntity, applicationId: protectedBenefitApplicationSubmissionDto.applicationId };
    const benefitApplicationResponseEntity = await this.benefitApplicationRepository.createBenefitApplication(protectedBenefitApplicationSubmissionEntity);
    const applicationCode = this.benefitApplicationDtoMapper.mapBenefitApplicationResponseEntityToApplicationCode(benefitApplicationResponseEntity);

    this.log.info('Benefit application confirmation received', {
      [ATTR_CDCP_APPLICATION_CONFIRMATION_CODE]: maskApplicationConfirmationCode(applicationCode),
      [ATTR_CDCP_APPLICATION_CHANNEL]: 'protected',
      ...userLogAttributes(),
    });
    return applicationCode;
  }
}
