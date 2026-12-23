import { inject, injectable } from 'inversify';

import { TYPES } from '~/.server/constants';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { userLogAttributes } from '~/.server/logging/user-log-attributes';
import { Traced } from '~/.server/observability/decorator';
import type { HCaptchaVerifyRequestDto, HCaptchaVerifyResponseDto } from '~/.server/web/dtos';
import type { HCaptchaDtoMapper } from '~/.server/web/mappers';
import type { HCaptchaRepository } from '~/.server/web/repositories';

export interface HCaptchaService {
  /**
   * Verifies a user's hCaptcha response.
   *
   * @param hCaptchaVerifyRequestDto The hCaptcha verify request dto that includes the hCaptcha response token, and optional IP address
   * @returns A Promise that resolves to the hCaptcha verify response dto that includes the success status and score if successful.
   */
  verifyHCaptchaResponse(hCaptchaVerifyRequestDto: HCaptchaVerifyRequestDto): Promise<HCaptchaVerifyResponseDto>;
}

@injectable()
export class DefaultHCaptchaService implements HCaptchaService {
  private readonly log: Logger;
  private readonly hCaptchaDtoMapper: HCaptchaDtoMapper;
  private readonly hCaptchaRepository: HCaptchaRepository;

  constructor(@inject(TYPES.HCaptchaDtoMapper) hCaptchaDtoMapper: HCaptchaDtoMapper, @inject(TYPES.HCaptchaRepository) hCaptchaRepository: HCaptchaRepository) {
    this.log = createLogger('DefaultHCaptchaService');
    this.hCaptchaDtoMapper = hCaptchaDtoMapper;
    this.hCaptchaRepository = hCaptchaRepository;
  }

  @Traced()
  async verifyHCaptchaResponse(hCaptchaVerifyRequestDto: HCaptchaVerifyRequestDto): Promise<HCaptchaVerifyResponseDto> {
    this.log.trace('Verifying hCaptcha response', userLogAttributes());

    const hCaptchaVerifyRequestEntity = this.hCaptchaDtoMapper.mapHCaptchaVerifyRequestDtoToHCaptchaVerifyRequestEntity(hCaptchaVerifyRequestDto);
    const hCaptchaVerifyResponseEntity = await this.hCaptchaRepository.verifyHCaptchaResponse(hCaptchaVerifyRequestEntity);
    const hCaptchaVerifyResponseDto = this.hCaptchaDtoMapper.mapHCaptchaVerifyResponseEntityToHCaptchaVerifyResponseDto(hCaptchaVerifyResponseEntity);

    this.log.trace('hCaptcha verification result mapped');
    return hCaptchaVerifyResponseDto;
  }
}
