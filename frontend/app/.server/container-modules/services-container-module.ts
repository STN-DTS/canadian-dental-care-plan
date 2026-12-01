import { ContainerModule } from 'inversify';
import type { BindingConstraints } from 'inversify';

import { DefaultAuditService } from '~/.server/audit/audit-service';
import { AppIdentityDiscoveryCacheConfig } from '~/.server/auth/app-identity-discovery-cache-config';
import { AppIdentityTokenCache } from '~/.server/auth/app-identity-token-cache';
import { AppIdentityTokenCacheConfig } from '~/.server/auth/app-identity-token-cache-config';
import type { AuthProvider } from '~/.server/auth/auth-provider-config-schema';
import type { AuthService } from '~/.server/auth/auth-service';
import { OpenIdAppIdentityClient } from '~/.server/auth/openid-app-identity-client';
import { DefaultRaoidcService } from '~/.server/auth/raoidc-service';
import type { ServerConfig } from '~/.server/configs';
import { TYPES } from '~/.server/constants';
import { DefaultBuildInfoService } from '~/.server/core';
import { DefaultRedisService } from '~/.server/data/redis/redis-service';
import {
  DefaultAddressValidationService,
  DefaultAppealUploadEligibilityService,
  DefaultApplicantService,
  DefaultApplicationStatusService,
  DefaultApplicationYearService,
  DefaultBenefitApplicationService,
  DefaultBenefitRenewalService,
  DefaultClientApplicationRenewalEligibilityService,
  DefaultClientApplicationService,
  DefaultClientEligibilityService,
  DefaultClientFriendlyStatusService,
  DefaultCountryService,
  DefaultCoverageService,
  DefaultDocumentUploadReasonService,
  DefaultDocumentUploadService,
  DefaultEvidentiaryDocumentService,
  DefaultEvidentiaryDocumentTypeService,
  DefaultFederalGovernmentInsurancePlanService,
  DefaultGCCommunicationMethodService,
  DefaultLanguageService,
  DefaultLetterService,
  DefaultLetterTypeService,
  DefaultMaritalStatusService,
  DefaultProfileService,
  DefaultProgramApplicantService,
  DefaultProvinceTerritoryStateService,
  DefaultProvincialGovernmentInsurancePlanService,
  DefaultRecordSourceService,
  DefaultSunLifeCommunicationMethodService,
  DefaultVerificationCodeService,
  StubVerificationCodeService,
} from '~/.server/domain/services';
import { DefaultHttpClient } from '~/.server/http';
import { DefaultInstrumentationService } from '~/.server/observability';
import type { MockName } from '~/.server/utils/env-utils';
import { throwAppError } from '~/.server/utils/error-utils';
import { DefaultDynatraceService, DefaultHCaptchaService } from '~/.server/web/services';
import { ErrorCodes } from '~/errors/error-codes';

function isMockEnabled(serverConfig: Pick<ServerConfig, 'ENABLED_MOCKS'>, mockName: MockName, shouldEnable: boolean) {
  return (metadata: BindingConstraints) => {
    const isMockIncluded = serverConfig.ENABLED_MOCKS.includes(mockName);
    return shouldEnable ? isMockIncluded : !isMockIncluded;
  };
}

function authProviderIs(serverConfig: Pick<ServerConfig, 'AUTH_PROVIDER'>, ...providers: ReadonlyArray<AuthProvider>) {
  return () => providers.includes(serverConfig.AUTH_PROVIDER);
}

/**
 * Bound for AUTH_PROVIDER=oidc until the iSAMS OIDC provider is implemented, so selecting it fails explicitly instead
 * of falling back to RAOIDC.
 */
function oidcAuthServiceNotImplemented(): AuthService {
  throwAppError('AUTH_PROVIDER=oidc is not implemented yet.', ErrorCodes.PLT_CONFIG_AUTH_PROVIDER_NOT_IMPLEMENTED);
}

function sessionTypeIs(serverConfig: Pick<ServerConfig, 'SESSION_STORAGE_TYPE'>, sessionType: ServerConfig['SESSION_STORAGE_TYPE']) {
  return (metadata: BindingConstraints) => {
    return serverConfig.SESSION_STORAGE_TYPE === sessionType;
  };
}

/**
 * Defines the container module for service bindings.
 */
export function createServicesContainerModule(serverConfig: Pick<ServerConfig, 'AUTH_PROVIDER' | 'ENABLED_MOCKS' | 'SESSION_STORAGE_TYPE'>): ContainerModule {
  // oxfmt-ignore
  return new ContainerModule((options) => {
    options.bind(TYPES.AddressValidationService).to(DefaultAddressValidationService);
    options.bind(TYPES.AppealUploadEligibilityService).to(DefaultAppealUploadEligibilityService);
    options.bind(TYPES.AppIdentityClient).to(OpenIdAppIdentityClient).inSingletonScope();
    options.bind(TYPES.AppIdentityTokenCache).to(AppIdentityTokenCache).inSingletonScope();
    options.bind(TYPES.AppIdentityDiscoveryCacheConfig).to(AppIdentityDiscoveryCacheConfig).inSingletonScope();
    options.bind(TYPES.AppIdentityTokenCacheConfig).to(AppIdentityTokenCacheConfig).inSingletonScope();
    options.bind(TYPES.ApplicantService).to(DefaultApplicantService);
    options.bind(TYPES.ApplicationStatusService).to(DefaultApplicationStatusService);
    options.bind(TYPES.ApplicationYearService).to(DefaultApplicationYearService);
    options.bind(TYPES.AuditService).to(DefaultAuditService);
    // AuthService bindings depend on the AUTH_PROVIDER configuration string; raoidc and mock share the RAOIDC flow
    options.bind(TYPES.AuthService).to(DefaultRaoidcService).when(authProviderIs(serverConfig, 'raoidc', 'mock'));
    options.bind(TYPES.AuthService).toDynamicValue(oidcAuthServiceNotImplemented).when(authProviderIs(serverConfig, 'oidc'));
    options.bind(TYPES.BenefitApplicationService).to(DefaultBenefitApplicationService);
    options.bind(TYPES.BenefitRenewalService).to(DefaultBenefitRenewalService);
    options.bind(TYPES.BuildInfoService).to(DefaultBuildInfoService);
    options.bind(TYPES.ClientApplicationService).to(DefaultClientApplicationService);
    options.bind(TYPES.ClientApplicationRenewalEligibilityService).to(DefaultClientApplicationRenewalEligibilityService);
    options.bind(TYPES.ClientEligibilityService).to(DefaultClientEligibilityService);
    options.bind(TYPES.ClientFriendlyStatusService).to(DefaultClientFriendlyStatusService);
    options.bind(TYPES.CountryService).to(DefaultCountryService);
    options.bind(TYPES.CoverageService).to(DefaultCoverageService);
    options.bind(TYPES.DocumentUploadService).to(DefaultDocumentUploadService);
    options.bind(TYPES.DocumentUploadReasonService).to(DefaultDocumentUploadReasonService);
    options.bind(TYPES.DynatraceService).to(DefaultDynatraceService);
    options.bind(TYPES.EvidentiaryDocumentService).to(DefaultEvidentiaryDocumentService);
    options.bind(TYPES.EvidentiaryDocumentTypeService).to(DefaultEvidentiaryDocumentTypeService);
    options.bind(TYPES.FederalGovernmentInsurancePlanService).to(DefaultFederalGovernmentInsurancePlanService);
    options.bind(TYPES.GCCommunicationMethodService).to(DefaultGCCommunicationMethodService);
    options.bind(TYPES.HCaptchaService).to(DefaultHCaptchaService);
    options.bind(TYPES.HttpClient).to(DefaultHttpClient);
    options.bind(TYPES.InstrumentationService).to(DefaultInstrumentationService);
    options.bind(TYPES.LanguageService).to(DefaultLanguageService);
    options.bind(TYPES.LetterService).to(DefaultLetterService);
    options.bind(TYPES.LetterTypeService).to(DefaultLetterTypeService);
    options.bind(TYPES.MaritalStatusService).to(DefaultMaritalStatusService);
    options.bind(TYPES.ProfileService).to(DefaultProfileService);
    options.bind(TYPES.ProgramApplicantService).to(DefaultProgramApplicantService);
    options.bind(TYPES.ProvinceTerritoryStateService).to(DefaultProvinceTerritoryStateService);
    options.bind(TYPES.ProvincialGovernmentInsurancePlanService).to(DefaultProvincialGovernmentInsurancePlanService);
    options.bind(TYPES.RecordSourceService).to(DefaultRecordSourceService);
    // RedisService bindings depend on the SESSION_STORAGE_TYPE configuration string
    options.bind(TYPES.RedisService).to(DefaultRedisService).when(sessionTypeIs(serverConfig, 'redis'));
    options.bind(TYPES.SunLifeCommunicationMethodService).to(DefaultSunLifeCommunicationMethodService);
    options.bind(TYPES.VerificationCodeService).to(DefaultVerificationCodeService).when(isMockEnabled(serverConfig, 'verification-code', false));
    options.bind(TYPES.VerificationCodeService).to(StubVerificationCodeService).when(isMockEnabled(serverConfig, 'verification-code', true));
  });
}
