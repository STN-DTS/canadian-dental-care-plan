import type { Redacted } from 'effect';
import { inject, injectable } from 'inversify';

import type { AccountMapperRepository } from '~/.server/auth/account-mapper-repository';
import { TYPES } from '~/.server/constants';
import { Traced } from '~/.server/observability/decorator';

export interface AccountMapperIdentityRequestDto {
  readonly accessToken: Redacted.Redacted<string>;
}

export interface AccountMapperIdentityDto {
  readonly appGuid: string;
  readonly sin: Redacted.Redacted<string>;
}

export interface AccountMapperService {
  getIdentity(request: AccountMapperIdentityRequestDto): Promise<AccountMapperIdentityDto>;
}

@injectable()
export class DefaultAccountMapperService implements AccountMapperService {
  private readonly repository: AccountMapperRepository;

  constructor(@inject(TYPES.AccountMapperRepository) repository: AccountMapperRepository) {
    this.repository = repository;
  }

  @Traced()
  async getIdentity({ accessToken }: AccountMapperIdentityRequestDto): Promise<AccountMapperIdentityDto> {
    const identity = await this.repository.getIdentity({ accessToken });
    return { appGuid: identity.app_guid, sin: identity.sin };
  }
}
