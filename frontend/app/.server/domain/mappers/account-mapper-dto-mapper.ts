import { Option } from 'effect';
import { injectable } from 'inversify';

import type { AccountMapperUserInfoRequestDto, AccountMapperUserInfoResponseDto } from '~/.server/domain/dtos';
import type { AccountMapperUserInfoRequestEntity, AccountMapperUserInfoResponseEntity } from '~/.server/domain/entities';

/**
 * Maps between AccountMapper service DTOs and repository wire entities.
 */
export interface AccountMapperDtoMapper {
  /** Maps a service-layer userinfo request DTO to the repository request entity. */
  mapAccountMapperUserInfoRequestDtoToAccountMapperUserInfoRequestEntity(requestDto: AccountMapperUserInfoRequestDto): AccountMapperUserInfoRequestEntity;
  /** Maps a validated repository userinfo response entity to the service-layer response DTO. */
  mapAccountMapperUserInfoResponseEntityToAccountMapperUserInfoResponseDto(responseEntity: AccountMapperUserInfoResponseEntity): AccountMapperUserInfoResponseDto;
}

@injectable()
export class DefaultAccountMapperDtoMapper implements AccountMapperDtoMapper {
  mapAccountMapperUserInfoRequestDtoToAccountMapperUserInfoRequestEntity(requestDto: AccountMapperUserInfoRequestDto): AccountMapperUserInfoRequestEntity {
    return {
      accessToken: requestDto.accessToken,
      ...(requestDto.ssoCorrelationId ? { ssoCorrelationId: requestDto.ssoCorrelationId } : {}),
    };
  }

  mapAccountMapperUserInfoResponseEntityToAccountMapperUserInfoResponseDto(responseEntity: AccountMapperUserInfoResponseEntity): AccountMapperUserInfoResponseDto {
    return {
      applicationGuid: responseEntity.applicationGuid,
      sin: responseEntity.sin,
      uid: Option.fromNullOr(responseEntity.uid),
    };
  }
}
