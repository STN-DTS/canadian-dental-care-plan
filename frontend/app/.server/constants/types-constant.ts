import type { HealthCheck } from '@dts-stn/health-checks';
import type { Newable } from 'inversify';

import type { AuditService } from '~/.server/audit/audit-service';
import type { BearerTokenResolver, TokenRolesExtractor } from '~/.server/auth';
import type { AccountMapperRepository } from '~/.server/auth/account-mapper-repository';
import type { AccountMapperRepositoryDefaultConfig } from '~/.server/auth/account-mapper-repository-default-config';
import type { AccountMapperService } from '~/.server/auth/account-mapper-service';
import type { AppIdentityClient } from '~/.server/auth/app-identity-client';
import type { AppIdentityDiscoveryCacheConfig } from '~/.server/auth/app-identity-discovery-cache-config';
import type { AppIdentityTokenCache } from '~/.server/auth/app-identity-token-cache';
import type { AppIdentityTokenCacheConfig } from '~/.server/auth/app-identity-token-cache-config';
import type { AuthClient } from '~/.server/auth/auth-client';
import type { AuthCookieConfig } from '~/.server/auth/auth-cookie-config';
import type { AuthHandshakeConfig } from '~/.server/auth/auth-handshake-config';
import type { AuthHandshakeCookieService } from '~/.server/auth/auth-handshake-cookie-service';
import type { AuthHandshakeStore } from '~/.server/auth/auth-handshake-store';
import type { AuthSessionIndex, AuthSessionIndexBackend, AuthSessionTerminator } from '~/.server/auth/auth-session-index';
import type { AuthSessionRefreshService, SessionRefreshLock } from '~/.server/auth/auth-session-refresh-service';
import type { IsamsAuthClientConfig } from '~/.server/auth/isams-auth-client-config';
import type { RaoidcAuthClientConfig } from '~/.server/auth/raoidc-auth-client-config';
import type { CacheFactory } from '~/.server/caching/cache-factory';
import type { ClientConfig, ServerConfig } from '~/.server/configs';
import type { UserContext } from '~/.server/context/user-context';
import type { BuildInfoService } from '~/.server/core';
import type { RedisService } from '~/.server/data/redis/redis-service';
import type { Store } from '~/.server/data/store/store';
import type {
  AccountMapperDtoMapper,
  AddressValidationDtoMapper,
  AppealUploadEligibilityDtoMapper,
  ApplicantDtoMapper,
  ApplicationStatusDtoMapper,
  ApplicationYearDtoMapper,
  BenefitApplicationDtoMapper,
  BenefitRenewalDtoMapper,
  ClientApplicationDtoMapper,
  ClientApplicationRenewalEligibilityDtoMapper,
  ClientEligibilityDtoMapper,
  ClientFriendlyStatusDtoMapper,
  CountryDtoMapper,
  DocumentUploadDtoMapper,
  DocumentUploadReasonDtoMapper,
  EvidentiaryDocumentDtoMapper,
  EvidentiaryDocumentTypeDtoMapper,
  FederalGovernmentInsurancePlanDtoMapper,
  GCCommunicationMethodDtoMapper,
  LanguageDtoMapper,
  LetterDtoMapper,
  LetterTypeDtoMapper,
  MaritalStatusDtoMapper,
  ProfileDtoMapper,
  ProgramApplicantDtoMapper,
  ProvinceTerritoryStateDtoMapper,
  ProvincialGovernmentInsurancePlanDtoMapper,
  RecordSourceDtoMapper,
  SunLifeCommunicationMethodDtoMapper,
  VerificationCodeDtoMapper,
} from '~/.server/domain/mappers';
import type {
  AddressValidationRepository,
  AppealUploadEligibilityRepository,
  ApplicantRepository,
  ApplicationStatusRepository,
  ApplicationYearRepository,
  BenefitApplicationRepository,
  BenefitRenewalRepository,
  ClientApplicationRepository,
  ClientEligibilityRepository,
  ClientFriendlyStatusRepository,
  CountryRepository,
  DocumentUploadReasonRepository,
  DocumentUploadRepository,
  EvidentiaryDocumentRepository,
  EvidentiaryDocumentTypeRepository,
  GovernmentInsurancePlanRepository,
  LetterRepository,
  LetterTypeRepository,
  ProfileRepository,
  ProvinceTerritoryStateRepository,
  VerificationCodeRepository,
} from '~/.server/domain/repositories';
import type { DocumentUploadRepositoryDefaultConfig } from '~/.server/domain/repositories/configs/document-upload-repository-default-config';
import type {
  AddressValidationService,
  AppealUploadEligibilityService,
  ApplicantService,
  ApplicationStatusService,
  ApplicationYearService,
  BenefitApplicationService,
  BenefitRenewalService,
  ClientApplicationRenewalEligibilityService,
  ClientApplicationService,
  ClientEligibilityService,
  ClientFriendlyStatusService,
  CountryService,
  CoverageService,
  DocumentUploadReasonService,
  DocumentUploadService,
  EvidentiaryDocumentService,
  FederalGovernmentInsurancePlanService,
  GCCommunicationMethodService,
  LanguageService,
  LetterService,
  LetterTypeService,
  MaritalStatusService,
  ProfileService,
  ProgramApplicantService,
  ProvinceTerritoryStateService,
  ProvincialGovernmentInsurancePlanService,
  RecordSourceService,
  SunLifeCommunicationMethodService,
  VerificationCodeService,
} from '~/.server/domain/services';
import type { EvidentiaryDocumentTypeService } from '~/.server/domain/services/evidentiary-document-type-service';
import type { HttpClient } from '~/.server/http/http-client';
import type { InstrumentationService } from '~/.server/observability';
import type { SessionStorageConfig } from '~/.server/routes/data/session-storage-config';
import type { SessionStorageRegistry } from '~/.server/routes/data/session-storage-registry';
import type { BenefitApplicationStateMapper, BenefitRenewalStateMapper } from '~/.server/routes/mappers';
import type { ProtectedApplicationStateResolver, PublicApplicationStateResolver } from '~/.server/routes/resolvers';
import type { SecurityHandler } from '~/.server/routes/security';
import type { AddressValidatorFactory, HomeAddressValidatorFactory, MailingAddressValidatorFactory } from '~/.server/routes/validators';
import { assignServiceIdentifiers, serviceIdentifier as serviceId } from '~/.server/utils/service-identifier-utils';
import type { DynatraceRumConfig } from '~/.server/web/configs/dynatrace-rum-config';
import type { HCaptchaDtoMapper } from '~/.server/web/mappers';
import type { HCaptchaRepository } from '~/.server/web/repositories';
import type { HCaptchaService } from '~/.server/web/services';
import type { AuthSessionValidator, HCaptchaValidator } from '~/.server/web/validators';

/**
 * Represents a type-safe service identifier used for dependency injection.
 *
 * This type enforces that only class constructors (`Newable<T>`) can be used
 * as service identifiers, avoiding plain strings or symbols.
 *
 * @template TInstance - The class or service instance associated with the identifier.
 *
 * @example
 * ```ts
 * const id: ServiceIdentifier<MyService> = serviceIdentifier('MyService');
 * ```
 */
export type ServiceIdentifier<TInstance = unknown> = Newable<TInstance>;

/**
 * Describes a map of service identifiers that can be used in a dependency injection container.
 *
 * Each property is a `ServiceIdentifier<T>`, where `T` is the type of the service associated with that identifier. This
 * structure allows for type-safe registration and retrieval of services from the container, ensuring that the correct
 * types are used throughout the application.
 *
 * @template T - The base type for services in the map (defaults to `unknown`).
 *
 * @example
 * ```ts
 * const TYPES: ServiceTypesMap = {
 *   MyService: serviceIdentifier<MyService>(),
 *   HttpClient: serviceIdentifier<HttpClient>(),
 * };
 * ```
 */
export type ServiceTypesMap<T = unknown> = Readonly<ServiceIdentifier<T>>;

/**
 * Collection of service identifiers used by the dependency injection container.
 *
 * Use this to register or retrieve dependencies from the container:
 *
 * @example
 * ```ts
 * const service = container.get(TYPES.MyService);
 * const validator = container.get(TYPES.HomeAddressValidatorFactory);
 * ```
 *
 * Each identifier is created using `serviceIdentifier<T>()`, ensuring type safety.
 *
 * @see assignServiceIdentifiers - Helper function that applies identifiers.
 */
export const TYPES = assignServiceIdentifiers({
  AccountMapperDtoMapper: serviceId<AccountMapperDtoMapper>(),
  AccountMapperRepository: serviceId<AccountMapperRepository>(),
  AccountMapperRepositoryDefaultConfig: serviceId<AccountMapperRepositoryDefaultConfig>(),
  AccountMapperService: serviceId<AccountMapperService>(),
  AddressValidationDtoMapper: serviceId<AddressValidationDtoMapper>(),
  AddressValidationRepository: serviceId<AddressValidationRepository>(),
  AddressValidationService: serviceId<AddressValidationService>(),
  AddressValidatorFactory: serviceId<AddressValidatorFactory>(),
  AppealUploadEligibilityDtoMapper: serviceId<AppealUploadEligibilityDtoMapper>(),
  AppealUploadEligibilityRepository: serviceId<AppealUploadEligibilityRepository>(),
  AppealUploadEligibilityService: serviceId<AppealUploadEligibilityService>(),
  AppIdentityClient: serviceId<AppIdentityClient>(),
  AppIdentityTokenCache: serviceId<AppIdentityTokenCache>(),
  AppIdentityDiscoveryCacheConfig: serviceId<AppIdentityDiscoveryCacheConfig>(),
  AppIdentityTokenCacheConfig: serviceId<AppIdentityTokenCacheConfig>(),
  ApplicantDtoMapper: serviceId<ApplicantDtoMapper>(),
  ApplicantRepository: serviceId<ApplicantRepository>(),
  ApplicantService: serviceId<ApplicantService>(),
  ApplicationStatusDtoMapper: serviceId<ApplicationStatusDtoMapper>(),
  ApplicationStatusRepository: serviceId<ApplicationStatusRepository>(),
  ApplicationStatusService: serviceId<ApplicationStatusService>(),
  ApplicationYearDtoMapper: serviceId<ApplicationYearDtoMapper>(),
  ApplicationYearRepository: serviceId<ApplicationYearRepository>(),
  ApplicationYearService: serviceId<ApplicationYearService>(),
  AuditService: serviceId<AuditService>(),
  AuthClient: serviceId<AuthClient>(),
  AuthCookieConfig: serviceId<AuthCookieConfig>(),
  AuthHandshakeConfig: serviceId<AuthHandshakeConfig>(),
  AuthHandshakeCookieService: serviceId<AuthHandshakeCookieService>(),
  AuthHandshakeStore: serviceId<AuthHandshakeStore>(),
  AuthLogoutTokenStore: serviceId<Store<boolean>>(),
  AuthSessionIndex: serviceId<AuthSessionIndex>(),
  AuthSessionIndexBackend: serviceId<AuthSessionIndexBackend>(),
  AuthSessionRefreshService: serviceId<AuthSessionRefreshService>(),
  AuthSessionTerminator: serviceId<AuthSessionTerminator>(),
  AuthSessionValidator: serviceId<AuthSessionValidator>(),
  AuthUser: serviceId<UserContext | undefined>(),
  BearerTokenResolver: serviceId<BearerTokenResolver>(),
  BenefitApplicationDtoMapper: serviceId<BenefitApplicationDtoMapper>(),
  BenefitApplicationRepository: serviceId<BenefitApplicationRepository>(),
  BenefitApplicationService: serviceId<BenefitApplicationService>(),
  BenefitApplicationStateMapper: serviceId<BenefitApplicationStateMapper>(),
  BenefitRenewalDtoMapper: serviceId<BenefitRenewalDtoMapper>(),
  BenefitRenewalRepository: serviceId<BenefitRenewalRepository>(),
  BenefitRenewalService: serviceId<BenefitRenewalService>(),
  BenefitRenewalStateMapper: serviceId<BenefitRenewalStateMapper>(),
  BuildInfoService: serviceId<BuildInfoService>(),
  CacheFactory: serviceId<CacheFactory>(),
  ClientApplicationDtoMapper: serviceId<ClientApplicationDtoMapper>(),
  ClientApplicationRepository: serviceId<ClientApplicationRepository>(),
  ClientApplicationService: serviceId<ClientApplicationService>(),
  ClientConfig: serviceId<ClientConfig>(),
  ClientEligibilityDtoMapper: serviceId<ClientEligibilityDtoMapper>(),
  ClientEligibilityRepository: serviceId<ClientEligibilityRepository>(),
  ClientEligibilityService: serviceId<ClientEligibilityService>(),
  ClientApplicationRenewalEligibilityDtoMapper: serviceId<ClientApplicationRenewalEligibilityDtoMapper>(),
  ClientApplicationRenewalEligibilityService: serviceId<ClientApplicationRenewalEligibilityService>(),
  ClientFriendlyStatusDtoMapper: serviceId<ClientFriendlyStatusDtoMapper>(),
  ClientFriendlyStatusRepository: serviceId<ClientFriendlyStatusRepository>(),
  ClientFriendlyStatusService: serviceId<ClientFriendlyStatusService>(),
  CountryDtoMapper: serviceId<CountryDtoMapper>(),
  CountryRepository: serviceId<CountryRepository>(),
  CountryService: serviceId<CountryService>(),
  CoverageService: serviceId<CoverageService>(),
  DocumentUploadDtoMapper: serviceId<DocumentUploadDtoMapper>(),
  DocumentUploadReasonDtoMapper: serviceId<DocumentUploadReasonDtoMapper>(),
  DocumentUploadReasonRepository: serviceId<DocumentUploadReasonRepository>(),
  DocumentUploadReasonService: serviceId<DocumentUploadReasonService>(),
  DocumentUploadRepository: serviceId<DocumentUploadRepository>(),
  DocumentUploadRepositoryDefaultConfig: serviceId<DocumentUploadRepositoryDefaultConfig>(),
  DocumentUploadService: serviceId<DocumentUploadService>(),
  DynatraceRumConfig: serviceId<DynatraceRumConfig>(),
  EvidentiaryDocumentDtoMapper: serviceId<EvidentiaryDocumentDtoMapper>(),
  EvidentiaryDocumentRepository: serviceId<EvidentiaryDocumentRepository>(),
  EvidentiaryDocumentService: serviceId<EvidentiaryDocumentService>(),
  EvidentiaryDocumentTypeDtoMapper: serviceId<EvidentiaryDocumentTypeDtoMapper>(),
  EvidentiaryDocumentTypeRepository: serviceId<EvidentiaryDocumentTypeRepository>(),
  EvidentiaryDocumentTypeService: serviceId<EvidentiaryDocumentTypeService>(),
  FederalGovernmentInsurancePlanDtoMapper: serviceId<FederalGovernmentInsurancePlanDtoMapper>(),
  FederalGovernmentInsurancePlanService: serviceId<FederalGovernmentInsurancePlanService>(),
  GCCommunicationMethodDtoMapper: serviceId<GCCommunicationMethodDtoMapper>(),
  GCCommunicationMethodService: serviceId<GCCommunicationMethodService>(),
  GovernmentInsurancePlanRepository: serviceId<GovernmentInsurancePlanRepository>(),
  HCaptchaDtoMapper: serviceId<HCaptchaDtoMapper>(),
  HCaptchaRepository: serviceId<HCaptchaRepository>(),
  HCaptchaService: serviceId<HCaptchaService>(),
  HCaptchaValidator: serviceId<HCaptchaValidator>(),
  HealthCheck: serviceId<HealthCheck>(),
  HealthTokenRolesExtractor: serviceId<TokenRolesExtractor>(),
  HomeAddressValidatorFactory: serviceId<HomeAddressValidatorFactory>(),
  HttpClient: serviceId<HttpClient>(),
  InstrumentationService: serviceId<InstrumentationService>(),
  IsamsAuthClientConfig: serviceId<IsamsAuthClientConfig>(),
  LanguageDtoMapper: serviceId<LanguageDtoMapper>(),
  LanguageService: serviceId<LanguageService>(),
  LetterDtoMapper: serviceId<LetterDtoMapper>(),
  LetterRepository: serviceId<LetterRepository>(),
  LetterService: serviceId<LetterService>(),
  LetterTypeDtoMapper: serviceId<LetterTypeDtoMapper>(),
  LetterTypeRepository: serviceId<LetterTypeRepository>(),
  LetterTypeService: serviceId<LetterTypeService>(),
  MailingAddressValidatorFactory: serviceId<MailingAddressValidatorFactory>(),
  MaritalStatusDtoMapper: serviceId<MaritalStatusDtoMapper>(),
  MaritalStatusService: serviceId<MaritalStatusService>(),
  ProfileDtoMapper: serviceId<ProfileDtoMapper>(),
  ProfileRepository: serviceId<ProfileRepository>(),
  ProfileService: serviceId<ProfileService>(),
  ProgramApplicantDtoMapper: serviceId<ProgramApplicantDtoMapper>(),
  ProgramApplicantService: serviceId<ProgramApplicantService>(),
  ProvinceTerritoryStateDtoMapper: serviceId<ProvinceTerritoryStateDtoMapper>(),
  ProvinceTerritoryStateRepository: serviceId<ProvinceTerritoryStateRepository>(),
  ProvinceTerritoryStateService: serviceId<ProvinceTerritoryStateService>(),
  ProtectedApplicationStateResolver: serviceId<ProtectedApplicationStateResolver>(),
  PublicApplicationStateResolver: serviceId<PublicApplicationStateResolver>(),
  ProvincialGovernmentInsurancePlanDtoMapper: serviceId<ProvincialGovernmentInsurancePlanDtoMapper>(),
  ProvincialGovernmentInsurancePlanService: serviceId<ProvincialGovernmentInsurancePlanService>(),
  RecordSourceDtoMapper: serviceId<RecordSourceDtoMapper>(),
  RecordSourceService: serviceId<RecordSourceService>(),
  RaoidcAuthClientConfig: serviceId<RaoidcAuthClientConfig>(),
  RedisService: serviceId<RedisService>(),
  SecurityHandler: serviceId<SecurityHandler>(),
  SessionRefreshLock: serviceId<SessionRefreshLock>(),
  ServerConfig: serviceId<ServerConfig>(),
  SessionStorageConfig: serviceId<SessionStorageConfig>(),
  SessionStorageRegistry: serviceId<SessionStorageRegistry>(),
  SunLifeCommunicationMethodDtoMapper: serviceId<SunLifeCommunicationMethodDtoMapper>(),
  SunLifeCommunicationMethodService: serviceId<SunLifeCommunicationMethodService>(),
  VerificationCodeDtoMapper: serviceId<VerificationCodeDtoMapper>(),
  VerificationCodeRepository: serviceId<VerificationCodeRepository>(),
  VerificationCodeService: serviceId<VerificationCodeService>(),
} as const satisfies ServiceTypesMap);
