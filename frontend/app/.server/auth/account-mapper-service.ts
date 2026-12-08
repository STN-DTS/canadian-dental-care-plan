import { inject, injectable } from 'inversify';

import type { AccountMapperRepository } from '~/.server/auth/account-mapper-repository';
import { TYPES } from '~/.server/constants';
import type { AccountMapperUserInfoRequestDto, AccountMapperUserInfoResponseDto } from '~/.server/domain/dtos';
import type { AccountMapperDtoMapper } from '~/.server/domain/mappers';
import { Traced } from '~/.server/observability/decorator';

/**
 * Service contract for resolving an authenticated iSAMS user's AccountMapper userinfo.
 * Only bound when `AUTH_PROVIDER=isams`.
 */
export interface AccountMapperService {
  /**
   * Resolves the user's AccountMapper userinfo DTO (`applicationGuid`, redacted `sin`, and optional `uid`).
   *
   * @param request - Request DTO containing the redacted iSAMS Bearer access token.
   * @returns Mapped AccountMapper response DTO with the SIN kept redacted.
   */
  getUserInfo(request: AccountMapperUserInfoRequestDto): Promise<AccountMapperUserInfoResponseDto>;
}

@injectable()
export class DefaultAccountMapperService implements AccountMapperService {
  private readonly dtoMapper: AccountMapperDtoMapper;
  private readonly repository: AccountMapperRepository;

  constructor(@inject(TYPES.AccountMapperDtoMapper) dtoMapper: AccountMapperDtoMapper, @inject(TYPES.AccountMapperRepository) repository: AccountMapperRepository) {
    this.dtoMapper = dtoMapper;
    this.repository = repository;
  }

  @Traced()
  async getUserInfo(request: AccountMapperUserInfoRequestDto): Promise<AccountMapperUserInfoResponseDto> {
    const requestEntity = this.dtoMapper.mapAccountMapperUserInfoRequestDtoToAccountMapperUserInfoRequestEntity(request);
    const responseEntity = await this.repository.getUserInfo(requestEntity);
    return this.dtoMapper.mapAccountMapperUserInfoResponseEntityToAccountMapperUserInfoResponseDto(responseEntity);
  }
}
