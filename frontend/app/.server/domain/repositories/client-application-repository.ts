import { Option, Redacted } from 'effect';
import { inject, injectable } from 'inversify';

import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import type { ClientApplicationBasicInfoRequestEntity, ClientApplicationEntity, ClientApplicationSinRequestEntity } from '~/.server/domain/entities';
import type { HttpClient } from '~/.server/http/http-client';
import type { Logger } from '~/.server/logging';
import { createLogger } from '~/.server/logging';
import { Traced } from '~/.server/observability/decorator';
import clientApplicationItaJsonDataSource from '~/.server/resources/power-platform/client-application-ita.json';
import clientApplicationJsonDataSource from '~/.server/resources/power-platform/client-application.json';
import { throwAppError } from '~/.server/utils/error-utils';
import { buildEndpointUrl } from '~/.server/utils/url-utils';
import { HttpStatusCodes } from '~/constants/http-status-codes';
import { ErrorCodes } from '~/errors/error-codes';
import { expectDefined } from '~/utils/assert-utils';

/**
 * A repository that provides access to client application data.
 */
export interface ClientApplicationRepository {
  /**
   * Finds a client application by basic info.
   *
   * @param clientApplicationBasicInfoRequestEntity The basic info request entity.
   * @returns A Promise that resolves to the client application entity if found, or `null` otherwise.
   */
  findClientApplicationByBasicInfo(clientApplicationBasicInfoRequestEntity: ClientApplicationBasicInfoRequestEntity): Promise<Option.Option<ClientApplicationEntity>>;

  /**
   * Finds a client application by SIN.
   *
   * @param clientApplicationSinRequestEntity The SIN request entity.
   * @returns A Promise that resolves to the client application entity if found, or `null` otherwise.
   */
  findClientApplicationBySin(clientApplicationSinRequestEntity: ClientApplicationSinRequestEntity): Promise<Option.Option<ClientApplicationEntity>>;
}

@injectable()
export class DefaultClientApplicationRepository implements ClientApplicationRepository {
  private readonly log: Logger;
  private readonly serverConfig: Pick<
    ServerConfig,
    'INTEROP_API_BASE_URI' | 'INTEROP_CLIENT_APPLICATION_BASE_URI' | 'INTEROP_CLIENT_APPLICATION_RETRIEVE_BENEFIT_APPLICATION_PATHNAME' | 'HTTP_PROXY_URL' | 'INTEROP_API_SUBSCRIPTION_KEY' | 'INTEROP_CLIENT_APPLICATION_SUBSCRIPTION_KEY'
  >;
  private readonly httpClient: HttpClient;
  private readonly subscriptionKey: Redacted.Redacted<string>;
  private readonly retrieveBenefitApplicationUrl: string;

  constructor(
    @inject(TYPES.ServerConfig) serverConfig: Pick<
      ServerConfig,
      'INTEROP_API_BASE_URI' | 'INTEROP_CLIENT_APPLICATION_BASE_URI' | 'INTEROP_CLIENT_APPLICATION_RETRIEVE_BENEFIT_APPLICATION_PATHNAME' | 'HTTP_PROXY_URL' | 'INTEROP_API_SUBSCRIPTION_KEY' | 'INTEROP_CLIENT_APPLICATION_SUBSCRIPTION_KEY'
    >,
    @inject(TYPES.HttpClient) httpClient: HttpClient,
  ) {
    this.log = createLogger('DefaultClientApplicationRepository');
    this.serverConfig = serverConfig;
    this.httpClient = httpClient;
    this.subscriptionKey = this.serverConfig.INTEROP_CLIENT_APPLICATION_SUBSCRIPTION_KEY ?? this.serverConfig.INTEROP_API_SUBSCRIPTION_KEY;
    this.retrieveBenefitApplicationUrl = buildEndpointUrl(this.serverConfig.INTEROP_CLIENT_APPLICATION_BASE_URI ?? this.serverConfig.INTEROP_API_BASE_URI, this.serverConfig.INTEROP_CLIENT_APPLICATION_RETRIEVE_BENEFIT_APPLICATION_PATHNAME);
  }

  @Traced()
  async findClientApplicationByBasicInfo(clientApplicationBasicInfoRequestEntity: ClientApplicationBasicInfoRequestEntity): Promise<Option.Option<ClientApplicationEntity>> {
    this.log.trace('Fetching client application by basic info');

    const url = new URL(this.retrieveBenefitApplicationUrl);
    const response = await this.httpClient.instrumentedFetch('http.client.interop-api.retrieve-benefit-application_by-basic-info.posts', url, {
      proxyUrl: this.serverConfig.HTTP_PROXY_URL,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Ocp-Apim-Subscription-Key': Redacted.value(this.subscriptionKey),
      },
      body: JSON.stringify(clientApplicationBasicInfoRequestEntity),
    });

    if (response.status === 200) {
      const data = (await response.json()) as ClientApplicationEntity;
      this.log.trace('Client application retrieved');
      return Option.some(data);
    }

    if (response.status === 204) {
      this.log.trace('Client application not found by basic info');
      return Option.none();
    }

    await response.text();

    if (response.status === HttpStatusCodes.TOO_MANY_REQUESTS) {
      // TODO ::: GjB ::: this throw is to facilitate enabling the application kill switch -- it should be removed once the killswitch functionality is removed
      throwAppError('Failed to POST for benefit application. Status: 429, Status Text: Too Many Requests', ErrorCodes.API_CLIENT_APPLICATION_FIND_BY_BASIC_INFO_RATE_LIMITED);
    }

    throwAppError('Basic-info client application lookup failed.', ErrorCodes.API_CLIENT_APPLICATION_FIND_BY_BASIC_INFO_FAILED);
  }

  @Traced()
  async findClientApplicationBySin(clientApplicationSinRequestEntity: ClientApplicationSinRequestEntity): Promise<Option.Option<ClientApplicationEntity>> {
    this.log.trace('Fetching client application by SIN');

    const url = new URL(this.retrieveBenefitApplicationUrl);
    const response = await this.httpClient.instrumentedFetch('http.client.interop-api.retrieve-benefit-application_by-sin.posts', url, {
      proxyUrl: this.serverConfig.HTTP_PROXY_URL,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Ocp-Apim-Subscription-Key': Redacted.value(this.subscriptionKey),
      },
      body: JSON.stringify(clientApplicationSinRequestEntity),
    });

    if (response.status === 200) {
      const data = (await response.json()) as ClientApplicationEntity;
      this.log.trace('Client application retrieved');
      return Option.some(data);
    }

    if (response.status === 204) {
      this.log.trace('Client application not found by SIN');
      return Option.none();
    }

    await response.text();

    if (response.status === HttpStatusCodes.TOO_MANY_REQUESTS) {
      // TODO ::: GjB ::: this throw is to facilitate enabling the application kill switch -- it should be removed once the killswitch functionality is removed
      throwAppError('Failed to POST to /retrieve-benefit-application. Status: 429, Status Text: Too Many Requests', ErrorCodes.API_CLIENT_APPLICATION_FIND_BY_SIN_RATE_LIMITED);
    }

    throwAppError('SIN client application lookup failed.', ErrorCodes.API_CLIENT_APPLICATION_FIND_BY_SIN_FAILED);
  }
}

@injectable()
export class MockClientApplicationRepository implements ClientApplicationRepository {
  private readonly mockApplicantFlags: ReadonlyMap<
    string,
    Readonly<{
      InvitationToApplyIndicator: boolean;
      PreviousTaxesFiledIndicator: boolean;
      ApplicantEarning?: ClientApplicationEntity['BenefitApplication']['Applicant']['ApplicantEarning'];
    }>
  > = new Map([
    // by basic info
    [
      '10000000001',
      {
        InvitationToApplyIndicator: true,
        PreviousTaxesFiledIndicator: false,
      },
    ],
    [
      '10000000002',
      {
        InvitationToApplyIndicator: false,
        PreviousTaxesFiledIndicator: true,
      },
    ],
    [
      '10000000003',
      {
        InvitationToApplyIndicator: false,
        PreviousTaxesFiledIndicator: true,
        ApplicantEarning: [],
      },
    ],
    [
      '10000000004',
      {
        InvitationToApplyIndicator: false,
        PreviousTaxesFiledIndicator: true,
        ApplicantEarning: [
          {
            BenefitEligibilityStatus: {
              StatusCode: {
                ReferenceDataID: '775170001',
              },
            },
            Coverage: [
              {
                CoverageCategoryCode: {
                  ReferenceDataName: 'Co-Pay Tier',
                },
                CoverageTierCode: {
                  ReferenceDataID: 'c12531e1-ef6d-49f9-9737-c32271fbba79',
                },
              },
            ],
            PrivateDentalInsuranceIndicator: true,
          },
        ],
      },
    ],
    // by sin
    [
      '800000002',
      {
        InvitationToApplyIndicator: true,
        PreviousTaxesFiledIndicator: true,
      },
    ],
    [
      '800000648',
      {
        InvitationToApplyIndicator: true,
        PreviousTaxesFiledIndicator: true,
      },
    ],
    [
      '700000003',
      {
        InvitationToApplyIndicator: false,
        PreviousTaxesFiledIndicator: true,
      },
    ],
    [
      '800011819',
      {
        InvitationToApplyIndicator: false,
        PreviousTaxesFiledIndicator: true,
        ApplicantEarning: [],
      },
    ],
    [
      '811222333',
      {
        InvitationToApplyIndicator: false,
        PreviousTaxesFiledIndicator: true,
        ApplicantEarning: [
          {
            BenefitEligibilityStatus: {
              StatusCode: {
                ReferenceDataID: '775170001',
              },
            },
            Coverage: [
              {
                CoverageCategoryCode: {
                  ReferenceDataName: 'Co-Pay Tier',
                },
                CoverageTierCode: {
                  ReferenceDataID: 'c12531e1-ef6d-49f9-9737-c32271fbba79',
                },
              },
            ],
            PrivateDentalInsuranceIndicator: true,
          },
        ],
      },
    ],
  ]);

  private readonly log: Logger;

  constructor() {
    this.log = createLogger('MockClientApplicationRepository');
  }

  async findClientApplicationByBasicInfo(clientApplicationBasicInfoRequestEntity: ClientApplicationBasicInfoRequestEntity): Promise<Option.Option<ClientApplicationEntity>> {
    this.log.debug('Fetching mock client application by basic info');

    const identificationId = expectDefined(clientApplicationBasicInfoRequestEntity.Applicant.ClientIdentification[0]?.IdentificationID, 'Expected identificationId to be defined');
    const personGivenName = expectDefined(clientApplicationBasicInfoRequestEntity.Applicant.PersonName.PersonGivenName[0], 'Expected personGivenName to be defined');
    const personSurName = clientApplicationBasicInfoRequestEntity.Applicant.PersonName.PersonSurName;
    const personBirthDate = clientApplicationBasicInfoRequestEntity.Applicant.PersonBirthDate.date;

    // If the ID is '10000000000', return a 404 error
    if (identificationId === '10000000000') {
      this.log.debug('Mock client application not found by basic info');
      return await Promise.resolve(Option.none());
    }

    // Otherwise, return specific flags or the default
    const { InvitationToApplyIndicator, PreviousTaxesFiledIndicator, ApplicantEarning } = this.mockApplicantFlags.get(identificationId) ?? {
      InvitationToApplyIndicator: clientApplicationJsonDataSource.BenefitApplication.Applicant.ApplicantDetail.InvitationToApplyIndicator,
      PreviousTaxesFiledIndicator: clientApplicationJsonDataSource.BenefitApplication.Applicant.ApplicantDetail.PreviousTaxesFiledIndicator,
    };

    const jsonDataSource = InvitationToApplyIndicator ? clientApplicationItaJsonDataSource : clientApplicationJsonDataSource;

    const clientApplicationEntity: ClientApplicationEntity = {
      ...jsonDataSource,
      BenefitApplication: {
        ...jsonDataSource.BenefitApplication,
        Applicant: {
          ...jsonDataSource.BenefitApplication.Applicant,
          PersonName: [
            {
              PersonGivenName: [personGivenName],
              PersonSurName: personSurName,
            },
          ],
          PersonBirthDate: {
            date: personBirthDate,
          },
          ApplicantDetail: {
            ...jsonDataSource.BenefitApplication.Applicant.ApplicantDetail,
            InvitationToApplyIndicator,
            PreviousTaxesFiledIndicator,
          },
          ApplicantEarning: ApplicantEarning ?? jsonDataSource.BenefitApplication.Applicant.ApplicantEarning,
        },
      },
    };

    this.log.debug('Mock client application retrieved');
    return await Promise.resolve(Option.some(clientApplicationEntity));
  }

  async findClientApplicationBySin(clientApplicationSinRequestEntity: ClientApplicationSinRequestEntity): Promise<Option.Option<ClientApplicationEntity>> {
    this.log.debug('Fetching mock client application by SIN');

    const personSINIdentification = clientApplicationSinRequestEntity.Applicant.PersonSINIdentification.IdentificationID;

    // If the ID is '900000001', return a 404 error
    if (personSINIdentification === '900000001') {
      this.log.debug('Mock client application not found by SIN');
      return await Promise.resolve(Option.none());
    }

    // Otherwise, return specific flags or the default
    const { InvitationToApplyIndicator, PreviousTaxesFiledIndicator, ApplicantEarning } = this.mockApplicantFlags.get(personSINIdentification) ?? {
      InvitationToApplyIndicator: clientApplicationJsonDataSource.BenefitApplication.Applicant.ApplicantDetail.InvitationToApplyIndicator,
      PreviousTaxesFiledIndicator: clientApplicationJsonDataSource.BenefitApplication.Applicant.ApplicantDetail.PreviousTaxesFiledIndicator,
    };

    const jsonDataSource = InvitationToApplyIndicator ? clientApplicationItaJsonDataSource : clientApplicationJsonDataSource;

    const clientApplicationEntity: ClientApplicationEntity = {
      ...jsonDataSource,
      BenefitApplication: {
        ...jsonDataSource.BenefitApplication,
        Applicant: {
          ...jsonDataSource.BenefitApplication.Applicant,
          PersonSINIdentification: {
            IdentificationID: personSINIdentification,
          },
          ApplicantDetail: {
            ...jsonDataSource.BenefitApplication.Applicant.ApplicantDetail,
            InvitationToApplyIndicator,
            PreviousTaxesFiledIndicator,
          },
          ApplicantEarning: ApplicantEarning ?? jsonDataSource.BenefitApplication.Applicant.ApplicantEarning,
        },
      },
    };

    this.log.debug('Mock client application retrieved');
    return await Promise.resolve(Option.some(clientApplicationEntity));
  }
}
