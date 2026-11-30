import { inject, injectable } from 'inversify';

import { AUDIT_EVENT_CLIENT_ELIGIBILITY_NUMBER_GET } from '~/.server/audit/audit-event-ids';
import type { AuditService } from '~/.server/audit/audit-service';
import { cacheKey, getOrSet } from '~/.server/caching/cache';
import type { CacheFactory } from '~/.server/caching/cache-factory';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import type { ClientEligibilityDto } from '~/.server/domain/dtos';
import type { ClientEligibilityDtoMapper } from '~/.server/domain/mappers';
import type { ClientEligibilityRepository } from '~/.server/domain/repositories';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { ATTR_CDCP_CACHE_TTL_MS } from '~/.server/logging/log-attributes';
import { Traced } from '~/.server/observability/decorator';
import { secondsToMilliseconds } from '~/utils/units-utils';

/**
 * A service that provides access to client eligibility data.
 */
export interface ClientEligibilityService {
  /**
   * Lists client eligibilities by client numbers.
   *
   * @param clientNumbers - An array of client numbers to retrieve eligibility information for.
   * @returns A Promise that resolves to a readonly map of client eligibility dtos keyed by client number.
   */
  listClientEligibilitiesByClientNumbers(clientNumbers: ReadonlyArray<string>): Promise<ReadonlyMap<string, ClientEligibilityDto>>;
}

@injectable()
export class DefaultClientEligibilityService implements ClientEligibilityService {
  private readonly log: Logger;
  private readonly clientEligibilityDtoMapper: ClientEligibilityDtoMapper;
  private readonly clientEligibilityRepository: ClientEligibilityRepository;
  private readonly auditService: AuditService;
  private readonly serverConfig: Pick<ServerConfig, 'ELIGIBILITY_STATUS_CODE_ELIGIBLE' | 'LOOKUP_SVC_CLIENT_ELIGIBILITY_CACHE_TTL_SECONDS' | 'LOOKUP_SVC_CLIENT_ELIGIBILITY_CACHE_MAX_SIZE'>;

  constructor(
    @inject(TYPES.ClientEligibilityDtoMapper) clientEligibilityDtoMapper: ClientEligibilityDtoMapper,
    @inject(TYPES.ClientEligibilityRepository) clientEligibilityRepository: ClientEligibilityRepository,
    @inject(TYPES.AuditService) auditService: AuditService,
    @inject(TYPES.ServerConfig) serverConfig: Pick<ServerConfig, 'ELIGIBILITY_STATUS_CODE_ELIGIBLE' | 'LOOKUP_SVC_CLIENT_ELIGIBILITY_CACHE_TTL_SECONDS' | 'LOOKUP_SVC_CLIENT_ELIGIBILITY_CACHE_MAX_SIZE'>,
    @inject(TYPES.CacheFactory) cacheFactory: CacheFactory,
  ) {
    this.log = createLogger('DefaultClientEligibilityService');
    this.clientEligibilityDtoMapper = clientEligibilityDtoMapper;
    this.clientEligibilityRepository = clientEligibilityRepository;
    this.auditService = auditService;
    this.serverConfig = serverConfig;

    this.init(cacheFactory);
  }

  private init(cacheFactory: CacheFactory): void {
    const clientEligibilityCacheTtl = secondsToMilliseconds(this.serverConfig.LOOKUP_SVC_CLIENT_ELIGIBILITY_CACHE_TTL_SECONDS);
    this.log.debug('Client eligibility cache configured', { [ATTR_CDCP_CACHE_TTL_MS]: clientEligibilityCacheTtl });

    // Only the fetch is cached; the public method audits every access, including cache hits.
    const cache = cacheFactory.getGlobalCache('CLIENT_ELIGIBILITY_SERVICE_BY_CLIENT_NUMBERS', { maxItems: this.serverConfig.LOOKUP_SVC_CLIENT_ELIGIBILITY_CACHE_MAX_SIZE, mode: 'shared' });
    const fetchClientEligibilities = this.fetchClientEligibilities.bind(this);

    this.fetchClientEligibilities = async (clientNumbers) => {
      const canonicalClientNumbers = [...new Set(clientNumbers)].toSorted();

      return await getOrSet(cache, {
        key: cacheKey(canonicalClientNumbers),
        factory: async () => await fetchClientEligibilities(clientNumbers),
        ttl: clientEligibilityCacheTtl,
      });
    };

    this.log.debug('DefaultClientEligibilityService initiated.');
  }

  @Traced()
  async listClientEligibilitiesByClientNumbers(clientNumbers: ReadonlyArray<string>): Promise<ReadonlyMap<string, ClientEligibilityDto>> {
    this.log.trace('Getting client eligibility');

    this.auditService.createAudit(AUDIT_EVENT_CLIENT_ELIGIBILITY_NUMBER_GET);

    const clientEligibilities = await this.fetchClientEligibilities(clientNumbers);

    this.log.trace('Returning client eligibility');
    return new Map(clientEligibilities.map((dto) => [dto.clientNumber, dto]));
  }

  private async fetchClientEligibilities(clientNumbers: ReadonlyArray<string>): Promise<ReadonlyArray<ClientEligibilityDto>> {
    const clientEligibilityRequestDto = clientNumbers.map((clientNumber) => ({ clientNumber }));
    const clientEligibilityRequestEntity = this.clientEligibilityDtoMapper.mapClientEligibilityRequestDtoToClientEligibilityRequestEntity(clientEligibilityRequestDto);
    const clientEligibilityEntities = await this.clientEligibilityRepository.listClientEligibilitiesByClientNumbers(clientEligibilityRequestEntity);
    const clientEligibilityDtos = clientEligibilityEntities.map((entity) => this.clientEligibilityDtoMapper.mapClientEligibilityEntityToClientEligibilityDto(entity));
    return clientEligibilityDtos;
  }
}
