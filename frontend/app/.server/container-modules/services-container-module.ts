import { ContainerModule } from 'inversify';
import type { BindingConstraints } from 'inversify';

import { DefaultAuditService } from '~/.server/audit/audit-service';
import { DefaultAccountMapperService } from '~/.server/auth/account-mapper-service';
import { AppIdentityDiscoveryCacheConfig } from '~/.server/auth/app-identity-discovery-cache-config';
import { AppIdentityTokenCache } from '~/.server/auth/app-identity-token-cache';
import { AppIdentityTokenCacheConfig } from '~/.server/auth/app-identity-token-cache-config';
import type { AuthProvider } from '~/.server/auth/auth-provider-config-schema';
import { DefaultAuthSessionIndex, DefaultAuthSessionTerminator, createAuthLogoutTokenStore } from '~/.server/auth/auth-session-index';
import { MemoryAuthSessionIndexBackend } from '~/.server/auth/auth-session-index-memory';
import { RedisAuthSessionIndexBackend } from '~/.server/auth/auth-session-index-redis';
import { DefaultAuthSessionRefreshService, MemorySessionRefreshLock, RedisSessionRefreshLock } from '~/.server/auth/auth-session-refresh-service';
import { IsamsAuthClient } from '~/.server/auth/isams-auth-client';
import { IsamsAuthClientConfig } from '~/.server/auth/isams-auth-client-config';
import { OpenIdAppIdentityClient } from '~/.server/auth/openid-app-identity-client';
import { RaoidcAuthClient } from '~/.server/auth/raoidc-auth-client';
import { RaoidcAuthClientConfig } from '~/.server/auth/raoidc-auth-client-config';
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
import { DefaultHttpClient } from '~/.server/http/http-client';
import { DefaultInstrumentationService } from '~/.server/observability';
import type { MockName } from '~/.server/utils/env-utils';
import { DefaultHCaptchaService } from '~/.server/web/services';

function isMockEnabled(serverConfig: Pick<ServerConfig, 'ENABLED_MOCKS'>, mockName: MockName, shouldEnable: boolean) {
  return (metadata: BindingConstraints) => {
    const isMockIncluded = serverConfig.ENABLED_MOCKS.includes(mockName);
    return shouldEnable ? isMockIncluded : !isMockIncluded;
  };
}

function authProviderIs(serverConfig: Pick<ServerConfig, 'AUTH_PROVIDER'>, provider: AuthProvider) {
  return () => serverConfig.AUTH_PROVIDER === provider;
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
    options.bind(TYPES.AccountMapperService).to(DefaultAccountMapperService).inSingletonScope().when(authProviderIs(serverConfig, 'isams'));
    options.bind(TYPES.AddressValidationService).to(DefaultAddressValidationService);
    options.bind(TYPES.AppealUploadEligibilityService).to(DefaultAppealUploadEligibilityService);
    options.bind(TYPES.AppIdentityClient).to(OpenIdAppIdentityClient).inSingletonScope();
    options.bind(TYPES.AppIdentityTokenCache).to(AppIdentityTokenCache).inSingletonScope();
    options.bind(TYPES.AppIdentityDiscoveryCacheConfig).to(AppIdentityDiscoveryCacheConfig).inSingletonScope();
    options.bind(TYPES.AppIdentityTokenCacheConfig).to(AppIdentityTokenCacheConfig).inSingletonScope();
    options.bind(TYPES.ApplicantService).to(DefaultApplicantService);
    options.bind(TYPES.ApplicationStatusService).to(DefaultApplicationStatusService);
    options.bind(TYPES.ApplicationYearService).to(DefaultApplicationYearService).inSingletonScope();
    options.bind(TYPES.AuditService).to(DefaultAuditService);
    // AuthClient bindings depend on the AUTH_PROVIDER configuration string
    options.bind(TYPES.AuthClient).to(RaoidcAuthClient).inSingletonScope().when(authProviderIs(serverConfig, 'raoidc'));
    options.bind(TYPES.AuthClient).to(IsamsAuthClient).inSingletonScope().when(authProviderIs(serverConfig, 'isams'));
    options.bind(TYPES.AuthLogoutTokenStore).toResolvedValue(createAuthLogoutTokenStore, [TYPES.ServerConfig]).inSingletonScope().when(authProviderIs(serverConfig, 'isams'));
    options.bind(TYPES.AuthSessionIndexBackend).to(RedisAuthSessionIndexBackend).inSingletonScope().when(() => serverConfig.AUTH_PROVIDER === 'isams' && serverConfig.SESSION_STORAGE_TYPE === 'redis');
    options.bind(TYPES.AuthSessionIndexBackend).to(MemoryAuthSessionIndexBackend).inSingletonScope().when(() => serverConfig.AUTH_PROVIDER === 'isams' && serverConfig.SESSION_STORAGE_TYPE === 'memory');
    options.bind(TYPES.AuthSessionTerminator).to(DefaultAuthSessionTerminator).inSingletonScope().when(authProviderIs(serverConfig, 'isams'));
    options.bind(TYPES.AuthSessionIndex).to(DefaultAuthSessionIndex).inSingletonScope().when(authProviderIs(serverConfig, 'isams'));
    options.bind(TYPES.SessionRefreshLock).to(RedisSessionRefreshLock).inSingletonScope().when(() => serverConfig.AUTH_PROVIDER === 'isams' && serverConfig.SESSION_STORAGE_TYPE === 'redis');
    options.bind(TYPES.SessionRefreshLock).to(MemorySessionRefreshLock).inSingletonScope().when(() => serverConfig.AUTH_PROVIDER === 'isams' && serverConfig.SESSION_STORAGE_TYPE === 'memory');
    options.bind(TYPES.AuthSessionRefreshService).to(DefaultAuthSessionRefreshService).inSingletonScope().when(authProviderIs(serverConfig, 'isams'));
    options.bind(TYPES.BenefitApplicationService).to(DefaultBenefitApplicationService);
    options.bind(TYPES.BenefitRenewalService).to(DefaultBenefitRenewalService);
    options.bind(TYPES.BuildInfoService).to(DefaultBuildInfoService).inSingletonScope();
    options.bind(TYPES.ClientApplicationService).to(DefaultClientApplicationService);
    options.bind(TYPES.ClientApplicationRenewalEligibilityService).to(DefaultClientApplicationRenewalEligibilityService);
    options.bind(TYPES.ClientEligibilityService).to(DefaultClientEligibilityService);
    options.bind(TYPES.ClientFriendlyStatusService).to(DefaultClientFriendlyStatusService);
    options.bind(TYPES.CountryService).to(DefaultCountryService);
    options.bind(TYPES.CoverageService).to(DefaultCoverageService);
    options.bind(TYPES.DocumentUploadService).to(DefaultDocumentUploadService);
    options.bind(TYPES.DocumentUploadReasonService).to(DefaultDocumentUploadReasonService);
    options.bind(TYPES.EvidentiaryDocumentService).to(DefaultEvidentiaryDocumentService);
    options.bind(TYPES.EvidentiaryDocumentTypeService).to(DefaultEvidentiaryDocumentTypeService);
    options.bind(TYPES.FederalGovernmentInsurancePlanService).to(DefaultFederalGovernmentInsurancePlanService);
    options.bind(TYPES.GCCommunicationMethodService).to(DefaultGCCommunicationMethodService);
    options.bind(TYPES.HCaptchaService).to(DefaultHCaptchaService);
    options.bind(TYPES.HttpClient).to(DefaultHttpClient).inSingletonScope();
    options.bind(TYPES.InstrumentationService).to(DefaultInstrumentationService).inSingletonScope();
    options.bind(TYPES.IsamsAuthClientConfig).to(IsamsAuthClientConfig).inSingletonScope().when(authProviderIs(serverConfig, 'isams'));
    options.bind(TYPES.LanguageService).to(DefaultLanguageService);
    options.bind(TYPES.LetterService).to(DefaultLetterService);
    options.bind(TYPES.LetterTypeService).to(DefaultLetterTypeService);
    options.bind(TYPES.MaritalStatusService).to(DefaultMaritalStatusService);
    options.bind(TYPES.ProfileService).to(DefaultProfileService);
    options.bind(TYPES.ProgramApplicantService).to(DefaultProgramApplicantService);
    options.bind(TYPES.ProvinceTerritoryStateService).to(DefaultProvinceTerritoryStateService);
    options.bind(TYPES.ProvincialGovernmentInsurancePlanService).to(DefaultProvincialGovernmentInsurancePlanService);
    options.bind(TYPES.RaoidcAuthClientConfig).to(RaoidcAuthClientConfig).inSingletonScope().when(authProviderIs(serverConfig, 'raoidc'));
    options.bind(TYPES.RecordSourceService).to(DefaultRecordSourceService);
    // RedisService bindings depend on the SESSION_STORAGE_TYPE configuration string
    options.bind(TYPES.RedisService).to(DefaultRedisService).inSingletonScope().when(sessionTypeIs(serverConfig, 'redis'));
    options.bind(TYPES.SunLifeCommunicationMethodService).to(DefaultSunLifeCommunicationMethodService);
    options.bind(TYPES.VerificationCodeService).to(DefaultVerificationCodeService).when(isMockEnabled(serverConfig, 'verification-code', false));
    options.bind(TYPES.VerificationCodeService).to(StubVerificationCodeService).when(isMockEnabled(serverConfig, 'verification-code', true));
  });
}
