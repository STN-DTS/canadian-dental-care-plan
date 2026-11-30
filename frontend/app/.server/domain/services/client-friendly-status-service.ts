import { Option } from 'effect';
import { inject, injectable } from 'inversify';

import { getOrSet } from '~/.server/caching/cache';
import type { GlobalCache } from '~/.server/caching/cache';
import type { CacheFactory } from '~/.server/caching/cache-factory';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import type { ClientFriendlyStatusDto, ClientFriendlyStatusLocalizedDto } from '~/.server/domain/dtos';
import { ClientFriendlyStatusNotFoundException } from '~/.server/domain/exceptions';
import type { ClientFriendlyStatusDtoMapper } from '~/.server/domain/mappers';
import type { ClientFriendlyStatusRepository } from '~/.server/domain/repositories';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { ATTR_CDCP_LOCALE } from '~/.server/logging/log-attributes';
import { secondsToMilliseconds } from '~/utils/units-utils';

/**
 * Service interface for managing client friendly status data.
 */
export interface ClientFriendlyStatusService {
  /**
   * Retrieves a specific client friendly status by its ID.
   *
   * @param id - The ID of the client friendly status to retrieve.
   * @returns The ClientFriendlyStatus DTO corresponding to the specified ID.
   * @throws {ClientFriendlyStatusNotFoundException} If no client friendly status is found with the specified ID.
   */
  getClientFriendlyStatusById(id: string): Promise<ClientFriendlyStatusDto>;

  /**
   * Retrieves a specific client friendly status by its ID with localized names.
   *
   * @param id - The ID of the client friendly status to retrieve.
   * @param locale - The desired locale (e.g., 'en' or 'fr').
   * @returns The ClientFriendlyStatusLocalized DTO corresponding to the specified ID.
   * @throws {ClientFriendlyStatusNotFoundException} If no client friendly status is found with the specified ID.
   */
  getLocalizedClientFriendlyStatusById(id: string, locale: AppLocale): Promise<ClientFriendlyStatusLocalizedDto>;
}

export type ClientFriendlyStatusServiceImpl_ServerConfig = Pick<ServerConfig, 'LOOKUP_SVC_CLIENT_FRIENDLY_STATUS_CACHE_TTL_SECONDS'>;

/**
 * Implementation of the ClientFriendlyStatusService interface.
 * This service provides methods to manage and retrieve client friendly status data.
 *
 * The service uses caching to optimize performance and reduce redundant
 * database lookups. It integrates with a logging system to trace operations.
 */
@injectable()
export class DefaultClientFriendlyStatusService implements ClientFriendlyStatusService {
  private readonly cache: GlobalCache;
  private readonly log: Logger;
  private readonly clientFriendlyStatusDtoMapper: ClientFriendlyStatusDtoMapper;
  private readonly clientFriendlyStatusRepository: ClientFriendlyStatusRepository;
  private readonly serverConfig: ClientFriendlyStatusServiceImpl_ServerConfig;

  /**
   * Constructs a new DefaultClientFriendlyStatusService instance.
   *
   * @param logFactory - A factory for creating logger instances.
   * @param clientFriendlyStatusDtoMapper - The mapper responsible for transforming client friendly status entities into DTOs.
   * @param clientFriendlyStatusRepository - The repository for accessing client friendly status data.
   * @param serverConfig - The server configuration containing necessary constants and cache TTL values.
   * @param cacheFactory - Supplies the caches used by this service.
   */
  constructor(
    @inject(TYPES.ClientFriendlyStatusDtoMapper) clientFriendlyStatusDtoMapper: ClientFriendlyStatusDtoMapper,
    @inject(TYPES.ClientFriendlyStatusRepository) clientFriendlyStatusRepository: ClientFriendlyStatusRepository,
    @inject(TYPES.ServerConfig) serverConfig: ClientFriendlyStatusServiceImpl_ServerConfig,
    @inject(TYPES.CacheFactory) cacheFactory: CacheFactory,
  ) {
    this.cache = cacheFactory.getGlobalCache('CLIENT_FRIENDLY_STATUS_SERVICE_ALL', { maxItems: 1, mode: 'shared' });
    this.log = createLogger('DefaultClientFriendlyStatusService');
    this.clientFriendlyStatusDtoMapper = clientFriendlyStatusDtoMapper;
    this.clientFriendlyStatusRepository = clientFriendlyStatusRepository;
    this.serverConfig = serverConfig;
  }

  async getClientFriendlyStatusById(id: string): Promise<ClientFriendlyStatusDto> {
    this.log.debug('Get client friendly status');

    const clientFriendlyStatuses = await this.listAllClientFriendlyStatuses();
    const clientFriendlyStatus = Option.fromNullishOr(clientFriendlyStatuses.find((status) => status.id === id));

    if (Option.isNone(clientFriendlyStatus)) {
      throw new ClientFriendlyStatusNotFoundException(`Client friendly status with id: [${id}] not found`);
    }

    this.log.trace('Returning client friendly status');
    return clientFriendlyStatus.value;
  }

  async getLocalizedClientFriendlyStatusById(id: string, locale: AppLocale): Promise<ClientFriendlyStatusLocalizedDto> {
    this.log.debug('Get localized client friendly status', { [ATTR_CDCP_LOCALE]: locale });
    const clientFriendlyStatusDto = await this.getClientFriendlyStatusById(id);
    const clientFriendlyStatusLocalizedDto = this.clientFriendlyStatusDtoMapper.mapClientFriendlyStatusDtoToClientFriendlyStatusLocalizedDto(clientFriendlyStatusDto, locale);
    this.log.trace('Returning localized client friendly status', { [ATTR_CDCP_LOCALE]: locale });
    return clientFriendlyStatusLocalizedDto;
  }

  private async listAllClientFriendlyStatuses(): Promise<ReadonlyArray<ClientFriendlyStatusDto>> {
    this.log.debug('Listing all client friendly statuses');
    return await getOrSet(this.cache, {
      key: 'ALL-STATUSES',
      factory: async () => {
        const clientFriendlyStatusEntities = await this.clientFriendlyStatusRepository.listAllClientFriendlyStatuses();
        return clientFriendlyStatusEntities.map((entity) => this.clientFriendlyStatusDtoMapper.mapClientFriendlyStatusEntityToClientFriendlyStatusDto(entity));
      },
      grace: '1h',
      ttl: secondsToMilliseconds(this.serverConfig.LOOKUP_SVC_CLIENT_FRIENDLY_STATUS_CACHE_TTL_SECONDS),
    });
  }
}
