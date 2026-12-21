import { ATTR_HTTP_REQUEST_METHOD, ATTR_URL_PATH } from '@opentelemetry/semantic-conventions';
import { Option } from 'effect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockProxy } from 'vitest-mock-extended';
import { anyArray, anyObject, mock } from 'vitest-mock-extended';

import type { ApplicantDto, ClientApplicationDto, ProgramApplicantDto } from '~/.server/domain/dtos';
import type { ApplicantService, ClientApplicationService, ClientEligibilityService, ProgramApplicantService } from '~/.server/domain/services';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { getSessionStorage } from '~/.server/routes/data/session-storage';
import type { SessionStorages } from '~/.server/routes/data/session-storage-registry';
import { DefaultSecurityHandler } from '~/.server/routes/security';
import type { ValidateRequestMethodParams } from '~/.server/routes/security';
import { getClientIpAddress } from '~/.server/utils/ip-address-utils';
import type { UserinfoToken } from '~/.server/utils/raoidc-utils';
import type { Session } from '~/.server/web/session';
import type { AuthSessionValidator, HCaptchaValidator } from '~/.server/web/validators';
import type { FeatureName } from '~/utils/env-utils';

vi.mock(import('~/.server/routes/data/session-storage'));
vi.mock(import('~/.server/utils/ip-address-utils'));

let applicantStorage: MockProxy<SessionStorages['applicant']>;
let programApplicantStorage: MockProxy<SessionStorages['programApplicant']>;
let clientApplicationStorage: MockProxy<SessionStorages['clientApplication']>;

beforeEach(() => {
  applicantStorage = mock<SessionStorages['applicant']>();
  programApplicantStorage = mock<SessionStorages['programApplicant']>();
  clientApplicationStorage = mock<SessionStorages['clientApplication']>();
  vi.mocked(getSessionStorage).mockReturnValue(mock<SessionStorages>({ applicant: applicantStorage, programApplicant: programApplicantStorage, clientApplication: clientApplicationStorage }));
});

describe('DefaultSecurityHandler', () => {
  let mockLogger: MockProxy<Logger>;
  let mockHCaptchaValidator: MockProxy<HCaptchaValidator>;
  let mockAuthSessionValidator: MockProxy<AuthSessionValidator>;
  let mockClientApplicationService: MockProxy<ClientApplicationService>;
  let mockApplicantService: MockProxy<ApplicantService>;
  let mockProgramApplicantService: MockProxy<ProgramApplicantService>;
  let mockClientEligibilityService: MockProxy<ClientEligibilityService>;
  let securityHandler: DefaultSecurityHandler;

  beforeEach(() => {
    // Mocking the dependencies
    mockLogger = mock<Logger>();
    vi.mocked(createLogger).mockReturnValue(mockLogger);
    mockHCaptchaValidator = mock<HCaptchaValidator>();
    mockAuthSessionValidator = mock<AuthSessionValidator>();
    mockClientApplicationService = mock<ClientApplicationService>();
    mockApplicantService = mock<ApplicantService>();
    mockProgramApplicantService = mock<ProgramApplicantService>();
    mockClientEligibilityService = mock<ClientEligibilityService>();

    // Creating an instance of DefaultSecurityHandler with the mocked dependencies
    securityHandler = new DefaultSecurityHandler(
      { ENABLED_FEATURES: ['hcaptcha'], ENROLLMENT_STATUS_CODE_ENROLLED: 'enrolled' }, // Mocked server config
      mockHCaptchaValidator,
      mockAuthSessionValidator,
      mockClientApplicationService,
      mockApplicantService,
      mockProgramApplicantService,
      mockClientEligibilityService,
    );
  });

  afterEach(() => {
    vi.resetAllMocks();
  });

  describe('validateAuthSession', () => {
    it('should throw a redirect response when the authenticated session is invalid', async () => {
      mockAuthSessionValidator.validateAuthSession.mockResolvedValue({ isValid: false, errorMessage: 'Invalid session' });

      const mockSession = mock<Session>();
      const mockRequestUrl = new URL('https://localhost:3000/en/protected-page');

      // Capture the thrown error
      const error = await securityHandler.validateAuthSession({ requestUrl: mockRequestUrl, session: mockSession }).catch((error_) => error_);

      // Assert the error is a Response object
      expect(error).toBeInstanceOf(Response);

      // Assert status code
      expect((error as Response).status).toBe(302);

      // Assert headers
      expect((error as Response).headers.get('Location')).toBe('/auth/login?returnto=%2Fen%2Fprotected-page%3F');
      expect((error as Response).headers.get('X-Remix-Reload-Document')).toBe('true');
    });

    it('should still redirect cleanly when the validator destroys the Express session so session.id throws afterward', async () => {
      let destroyed = false;
      const mockSession = mock<Session>();
      Object.defineProperty(mockSession, 'id', {
        get() {
          if (destroyed) {
            throw new Error('Express session missing or destroyed.');
          }

          return 'expired-session-id';
        },
      });
      mockAuthSessionValidator.validateAuthSession.mockImplementation(async () => {
        destroyed = true;
        return await Promise.resolve({ isValid: false, errorMessage: 'Session expired' });
      });

      const mockRequestUrl = new URL('https://localhost:3000/en/protected-page');
      const error = await securityHandler.validateAuthSession({ requestUrl: mockRequestUrl, session: mockSession }).catch((error_) => error_);

      expect(error).toBeInstanceOf(Response);
      expect((error as Response).status).toBe(302);
      expect((error as Response).headers.get('Location')).toBe('/auth/login?returnto=%2Fen%2Fprotected-page%3F');
    });

    it('should not throw anything when the authenticated session is valid', async () => {
      // Mocking the result of the authenticated session validation
      mockAuthSessionValidator.validateAuthSession.mockResolvedValue({ isValid: true });

      const mockSession = mock<Session>();
      const mockRequestUrl = new URL('https://localhost:3000/en/protected-page');

      // Expect no error if session is valid
      await expect(securityHandler.validateAuthSession({ requestUrl: mockRequestUrl, session: mockSession })).resolves.not.toThrow();
    });
  });

  describe('validateFeatureEnabled', () => {
    it('should throw 404 if feature is not enabled', () => {
      const feature: FeatureName = 'status';

      const securityHandler = new DefaultSecurityHandler(
        { ENABLED_FEATURES: ['hcaptcha'], ENROLLMENT_STATUS_CODE_ENROLLED: 'enrolled' }, // Mocked server config
        mockHCaptchaValidator,
        mockAuthSessionValidator,
        mockClientApplicationService,
        mockApplicantService,
        mockProgramApplicantService,
        mockClientEligibilityService,
      );

      expect(() => securityHandler.validateFeatureEnabled(feature)).toThrow(
        expect.objectContaining({
          data: null,
          init: { status: 404 },
          type: 'DataWithResponseInit',
        }),
      );
    });

    it('should not throw if feature is enabled', () => {
      const feature: FeatureName = 'hcaptcha';

      const securityHandler = new DefaultSecurityHandler(
        { ENABLED_FEATURES: ['hcaptcha'], ENROLLMENT_STATUS_CODE_ENROLLED: 'enrolled' }, // Mocked server config
        mockHCaptchaValidator,
        mockAuthSessionValidator,
        mockClientApplicationService,
        mockApplicantService,
        mockProgramApplicantService,
        mockClientEligibilityService,
      );

      expect(() => securityHandler.validateFeatureEnabled(feature)).not.toThrow();
    });
  });

  describe('validateHCaptchaResponse', () => {
    it('should call the onInvalidHCaptcha callback if the hCaptcha response is invalid', async () => {
      // Mocking the hCaptcha validation to return an invalid result
      mockHCaptchaValidator.validateHCaptchaResponse.mockResolvedValue({ isValid: false, errorMessage: 'Invalid hCaptcha' });

      const mockFormData = mock<FormData>();
      mockFormData.get.calledWith('h-captcha-response').mockReturnValue('invalid-response');
      const mockRequest = mock<Request>();
      const mockOnInvalidHCaptcha = vi.fn();
      vi.mocked(getClientIpAddress).mockReturnValue('192.168.0.1');

      const params = {
        formData: mockFormData,
        request: mockRequest,
      };

      await securityHandler.validateHCaptchaResponse(params, mockOnInvalidHCaptcha);

      expect(mockFormData.get).toBeCalledWith('h-captcha-response');
      expect(getClientIpAddress).toHaveBeenCalledWith(mockRequest);
      expect(mockOnInvalidHCaptcha).toHaveBeenCalled();
    });

    it('should skip hCaptcha validation if the feature is disabled', async () => {
      // Mocking the server config to disable hCaptcha
      securityHandler = new DefaultSecurityHandler(
        { ENABLED_FEATURES: [], ENROLLMENT_STATUS_CODE_ENROLLED: 'enrolled' }, // hCaptcha feature is not enabled
        mockHCaptchaValidator,
        mockAuthSessionValidator,
        mockClientApplicationService,
        mockApplicantService,
        mockProgramApplicantService,
        mockClientEligibilityService,
      );

      const mockFormData = mock<FormData>();
      mockFormData.get.calledWith('h-captcha-response').mockReturnValue('some-response');
      const mockRequest = mock<Request>();
      const mockOnInvalidHCaptcha = vi.fn();
      vi.mocked(getClientIpAddress).mockReturnValue('192.168.0.1');

      const params = {
        formData: mockFormData,
        request: mockRequest,
      };

      await securityHandler.validateHCaptchaResponse(params, mockOnInvalidHCaptcha);

      // Expect the callback not to be called if hCaptcha feature is disabled
      expect(mockFormData.get).not.toBeCalled();
      expect(getClientIpAddress).not.toHaveBeenCalled();
      expect(mockOnInvalidHCaptcha).not.toHaveBeenCalled();
    });

    it('should not call the onInvalidHCaptcha callback if the hCaptcha response is valid', async () => {
      // Mocking the hCaptcha validation to return a valid result
      mockHCaptchaValidator.validateHCaptchaResponse.mockResolvedValue({ isValid: true });

      const mockFormData = mock<FormData>();
      mockFormData.get.calledWith('h-captcha-response').mockReturnValue('some-response');
      const mockRequest = mock<Request>();
      const mockOnInvalidHCaptcha = vi.fn();
      vi.mocked(getClientIpAddress).mockReturnValue('192.168.0.1');

      const params = {
        formData: mockFormData,
        request: mockRequest,
      };

      await securityHandler.validateHCaptchaResponse(params, mockOnInvalidHCaptcha);

      // Expect the callback not to be called if validation passes
      expect(mockOnInvalidHCaptcha).not.toHaveBeenCalled();
      expect(mockFormData.get).toBeCalledWith('h-captcha-response');
      expect(getClientIpAddress).toHaveBeenCalledWith(mockRequest);
    });

    it('should pass an empty string rather than "null" when h-captcha-response is absent from FormData', async () => {
      mockHCaptchaValidator.validateHCaptchaResponse.mockResolvedValue({ isValid: true });

      const mockFormData = mock<FormData>();
      mockFormData.get.calledWith('h-captcha-response').mockReturnValue(null);
      const mockRequest = mock<Request>();
      const mockOnInvalidHCaptcha = vi.fn();
      vi.mocked(getClientIpAddress).mockReturnValue('192.168.0.1');

      await securityHandler.validateHCaptchaResponse({ formData: mockFormData, request: mockRequest }, mockOnInvalidHCaptcha);

      expect(mockHCaptchaValidator.validateHCaptchaResponse).toHaveBeenCalledWith({
        hCaptchaResponse: '',
        ipAddress: '192.168.0.1',
      });
      expect(mockOnInvalidHCaptcha).not.toHaveBeenCalled();
    });
  });

  describe('validateRequestMethod', () => {
    it('should allow valid request methods', () => {
      const allowedMethods: ValidateRequestMethodParams['allowedMethods'] = ['GET', 'POST'];
      const request = new Request('https://example.com/test', { method: 'GET' });

      securityHandler.validateRequestMethod({ allowedMethods, request });

      expect(mockLogger.debug).toHaveBeenCalledWith('Validating request method', { [ATTR_HTTP_REQUEST_METHOD]: 'GET', [ATTR_URL_PATH]: '/test', 'cdcp.http.allowed_methods': allowedMethods });
      expect(mockLogger.debug).toHaveBeenCalledWith('Request method is allowed', { [ATTR_HTTP_REQUEST_METHOD]: 'GET', [ATTR_URL_PATH]: '/test', 'cdcp.http.allowed_methods': allowedMethods });
    });

    it('should throw 405 error for invalid request methods', () => {
      const allowedMethods: ValidateRequestMethodParams['allowedMethods'] = ['GET', 'POST'];
      const request = new Request('https://example.com/test', { method: 'PUT' });

      expect(() => securityHandler.validateRequestMethod({ allowedMethods, request })).toThrow(
        expect.objectContaining({
          data: { message: 'Method PUT not allowed' },
          init: { status: 405 },
          type: 'DataWithResponseInit',
        }),
      );

      expect(mockLogger.debug).toHaveBeenCalledWith('Validating request method', { [ATTR_HTTP_REQUEST_METHOD]: 'PUT', [ATTR_URL_PATH]: '/test', 'cdcp.http.allowed_methods': allowedMethods });
      expect(mockLogger.debug).toHaveBeenCalledWith('Request method not allowed; returning 405 response', { [ATTR_HTTP_REQUEST_METHOD]: 'PUT', [ATTR_URL_PATH]: '/test', 'cdcp.http.allowed_methods': allowedMethods });
    });
  });

  describe('requireClientApplication', () => {
    it('should throw redirect to auth/login if the session does not contain a userInfoToken or sin', async () => {
      const mockSession = mock<Session>();
      mockSession.id = 'session-id';
      mockSession.find.calledWith('userInfoToken').mockReturnValue(Option.none());

      const mockRequestUrl = new URL('https://localhost:3000/en/protected-page');
      const params = { lang: 'en' };

      const error = await securityHandler.requireClientApplication({ requestUrl: mockRequestUrl, params, session: mockSession }).catch((error_) => error_);

      expect(error).toBeInstanceOf(Response);
      expect((error as Response).status).toBe(302);
      expect((error as Response).headers.get('Location')).toBe('/auth/login?returnto=%2Fen%2Fprotected-page%3F');
    });

    it('should throw a redirect response to data-unavailable if no client application is found', async () => {
      const mockSession = mock<Session>();
      mockSession.id = 'session-id';
      clientApplicationStorage.find.mockResolvedValue(Option.none());
      const userInfoToken = mock<UserinfoToken>({ sin: '123456789', sub: 'user-id' });
      mockSession.find.calledWith('userInfoToken').mockReturnValue(Option.some(userInfoToken));

      const mockRequestUrl = new URL('https://localhost:3000/en/protected-page');
      const params = { lang: 'en' };

      mockClientApplicationService.findClientApplicationBySin.calledWith(anyObject({ sin: '123456789', applicationYearId: '', sub: 'user-id' })).mockResolvedValueOnce(Option.none());

      const error = await securityHandler.requireClientApplication({ requestUrl: mockRequestUrl, params, session: mockSession }).catch((error_) => error_);

      expect(error).toBeInstanceOf(Response);
      expect((error as Response).status).toBe(302);
      expect((error as Response).headers.get('Location')).toBe('/en/protected/data-unavailable');
      expect(clientApplicationStorage.set).not.toHaveBeenCalled();
    });

    // added test for the new redirectUrl option
    it('should throw a redirect response to the custom redirectUrl if no client application is found', async () => {
      const mockSession = mock<Session>();
      mockSession.id = 'session-id';
      clientApplicationStorage.find.mockResolvedValue(Option.none());
      const userInfoToken = mock<UserinfoToken>({ sin: '123456789', sub: 'user-id' });
      mockSession.find.calledWith('userInfoToken').mockReturnValue(Option.some(userInfoToken));

      const mockRequestUrl = new URL('https://localhost:3000/en/protected-page');
      const params = { lang: 'en' };
      const customRedirectUrl = '/en/custom-data-unavailable';

      mockClientApplicationService.findClientApplicationBySin.calledWith(anyObject({ sin: '123456789', applicationYearId: '', sub: 'user-id' })).mockResolvedValueOnce(Option.none());

      const error = await securityHandler.requireClientApplication({ requestUrl: mockRequestUrl, params, session: mockSession, options: { redirectUrl: customRedirectUrl } }).catch((error_) => error_);

      expect(error).toBeInstanceOf(Response);
      expect((error as Response).status).toBe(302);
      expect((error as Response).headers.get('Location')).toBe(customRedirectUrl);
    });

    it('should return and cache the client application if found', async () => {
      const mockSession = mock<Session>();
      mockSession.id = 'session-id';
      clientApplicationStorage.find.mockResolvedValue(Option.none());
      const userInfoToken = mock<UserinfoToken>({ sin: '123456789', sub: 'user-id' });
      mockSession.find.calledWith('userInfoToken').mockReturnValue(Option.some(userInfoToken));

      const mockRequestUrl = new URL('https://localhost:3000/en/protected-page');
      const params = { lang: 'en' };

      const mockClientApplication = mock<ClientApplicationDto>({
        applicantInformation: {
          firstName: 'John',
          lastName: 'Doe',
          clientId: 'client-id',
          clientNumber: 'client-number',
          maritalStatus: 'single',
          socialInsuranceNumber: '123456789',
        },
      });

      mockClientApplicationService.findClientApplicationBySin.calledWith(anyObject({ sin: '123456789', applicationYearId: '', sub: 'user-id' })).mockResolvedValue(Option.some(mockClientApplication));

      const clientApplication = await securityHandler.requireClientApplication({ requestUrl: mockRequestUrl, params, session: mockSession });
      expect(clientApplication).toBe(mockClientApplication);
      expect(clientApplicationStorage.set).toHaveBeenCalledExactlyOnceWith(mockClientApplication, undefined);
      expect(getSessionStorage).toHaveBeenCalledWith(mockSession);
    });

    it('should return a cached client application from session storage without querying the service', async () => {
      const mockSession = mock<Session>();
      mockSession.id = 'session-id';
      const userInfoToken = mock<UserinfoToken>({ sin: '123456789', sub: 'user-id' });
      mockSession.find.calledWith('userInfoToken').mockReturnValue(Option.some(userInfoToken));
      const cached = mock<ClientApplicationDto>({ applicantInformation: { clientId: 'client-id', clientNumber: 'client-number' } });
      clientApplicationStorage.find.mockResolvedValue(Option.some(cached));

      const result = await securityHandler.requireClientApplication({
        requestUrl: new URL('https://localhost:3000/en/protected-page'),
        params: { lang: 'en' },
        session: mockSession,
      });

      expect(result).toBe(cached);
      expect(mockClientApplicationService.findClientApplicationBySin).not.toHaveBeenCalled();
      expect(clientApplicationStorage.set).not.toHaveBeenCalled();
    });
  });

  describe('requireApplicant', () => {
    it('should return and cache an applicant without an assigned type', async () => {
      const mockSession = mock<Session>();
      mockSession.id = 'session-id';
      applicantStorage.find.mockResolvedValue(Option.none());
      const userInfoToken = mock<UserinfoToken>({ sin: '123456789', sub: 'user-id' });
      mockSession.find.calledWith('userInfoToken').mockReturnValue(Option.some(userInfoToken));

      const applicant = mock<ApplicantDto>({ applicantType: undefined, clientNumber: 'client-number' });
      mockApplicantService.findApplicantBySin.mockResolvedValue(Option.some(applicant));

      const result = await securityHandler.requireApplicant({
        requestUrl: new URL('https://localhost:3000/en/protected/documents'),
        params: { lang: 'en' },
        session: mockSession,
      });

      expect(result).toBe(applicant);
      expect(mockApplicantService.findApplicantBySin).toHaveBeenCalledWith({ sin: '123456789' });
      expect(mockProgramApplicantService.findProgramApplicantBySin).not.toHaveBeenCalled();
      expect(applicantStorage.set).toHaveBeenCalledWith(applicant);
    });

    it('should return a cached applicant from session storage', async () => {
      const mockSession = mock<Session>();
      mockSession.id = 'session-id';
      const applicant = mock<ApplicantDto>({ clientNumber: 'client-number' });
      applicantStorage.find.mockResolvedValue(Option.some(applicant));
      const userInfoToken = mock<UserinfoToken>({ sin: '123456789', sub: 'user-id' });
      mockSession.find.calledWith('userInfoToken').mockReturnValue(Option.some(userInfoToken));

      const result = await securityHandler.requireApplicant({
        requestUrl: new URL('https://localhost:3000/en/protected/documents'),
        params: { lang: 'en' },
        session: mockSession,
      });

      expect(result).toBe(applicant);
      expect(mockApplicantService.findApplicantBySin).not.toHaveBeenCalled();
    });
  });

  describe('requireProgramApplicant', () => {
    it('should return an applicant with an assigned type', async () => {
      const session = mock<Session>();
      session.id = 'session-id';
      programApplicantStorage.find.mockResolvedValue(Option.none());
      const userInfoToken = mock<UserinfoToken>({ sin: '123456789', sub: 'user-id' });
      session.find.calledWith('userInfoToken').mockReturnValue(Option.some(userInfoToken));
      const programApplicant = mock<ProgramApplicantDto>({ applicantType: '775170000' });
      mockProgramApplicantService.findProgramApplicantBySin.mockResolvedValue(Option.some(programApplicant));

      const result = await securityHandler.requireProgramApplicant({
        requestUrl: new URL('https://localhost:3000/en/protected/application'),
        params: { lang: 'en' },
        session,
      });

      expect(result).toBe(programApplicant);
      expect(mockProgramApplicantService.findProgramApplicantBySin).toHaveBeenCalledWith({ sin: '123456789' });
      expect(programApplicantStorage.set).toHaveBeenCalledWith(programApplicant);
    });

    it('should return a program applicant from session storage', async () => {
      const session = mock<Session>();
      session.id = 'session-id';
      const userInfoToken = mock<UserinfoToken>({ sin: '123456789', sub: 'user-id' });
      session.find.calledWith('userInfoToken').mockReturnValue(Option.some(userInfoToken));
      const programApplicant = mock<ProgramApplicantDto>({ applicantType: '775170000' });
      programApplicantStorage.find.mockResolvedValue(Option.some(programApplicant));

      const result = await securityHandler.requireProgramApplicant({
        requestUrl: new URL('https://localhost:3000/en/protected/application'),
        params: { lang: 'en' },
        session,
      });

      expect(result).toBe(programApplicant);
      expect(mockProgramApplicantService.findProgramApplicantBySin).not.toHaveBeenCalled();
    });

    it('should redirect when no program applicant is found', async () => {
      const session = mock<Session>();
      session.id = 'session-id';
      programApplicantStorage.find.mockResolvedValue(Option.none());
      const userInfoToken = mock<UserinfoToken>({ sin: '123456789', sub: 'user-id' });
      session.find.calledWith('userInfoToken').mockReturnValue(Option.some(userInfoToken));
      mockProgramApplicantService.findProgramApplicantBySin.mockResolvedValue(Option.none());

      const error = await securityHandler
        .requireProgramApplicant({
          requestUrl: new URL('https://localhost:3000/en/protected/application'),
          params: { lang: 'en' },
          session,
        })
        .catch((error_) => error_);

      expect(error).toBeInstanceOf(Response);
      expect((error as Response).status).toBe(302);
      expect((error as Response).headers.get('Location')).toBe('/en/protected/data-unavailable');
      expect(mockProgramApplicantService.findProgramApplicantBySin).toHaveBeenCalledWith({ sin: '123456789' });
    });
  });

  describe('requireEnrolledApplicant', () => {
    it('should throw redirect to ineligible page if the applicant is not enrolled', async () => {
      const clientNumber = 'client-number-123';
      const params = { lang: 'en' };

      mockClientEligibilityService.listClientEligibilitiesByClientNumbers //
        .calledWith(anyArray([clientNumber]))
        .mockResolvedValueOnce(
          new Map([
            [
              clientNumber,
              {
                clientId: 'client-id-123',
                clientNumber: clientNumber,
                earnings: [],
                firstName: 'John',
                lastName: 'Doe',
                eligibilityStatusCode: 'eligible',
                enrollmentStatusCode: 'not-enrolled',
              },
            ],
          ]),
        );

      const error = await securityHandler.requireEnrolledApplicant({ clientNumber, params }).catch((error_) => error_);

      expect(error).toBeInstanceOf(Response);
      expect((error as Response).status).toBe(302);
      expect((error as Response).headers.get('Location')).toBe('/en/protected/data-unavailable');
    });

    it('should not throw if the applicant is enrolled', async () => {
      const clientNumber = 'client-number-123';
      const params = { lang: 'en' };

      mockClientEligibilityService.listClientEligibilitiesByClientNumbers //
        .calledWith(anyArray([clientNumber]))
        .mockResolvedValueOnce(
          new Map([
            [
              clientNumber,
              {
                clientId: 'client-id-123',
                clientNumber: clientNumber,
                earnings: [],
                firstName: 'John',
                lastName: 'Doe',
                eligibilityStatusCode: 'eligible',
                enrollmentStatusCode: 'enrolled',
              },
            ],
          ]),
        );

      await expect(securityHandler.requireEnrolledApplicant({ clientNumber, params })).resolves.not.toThrow();
    });
  });
});
