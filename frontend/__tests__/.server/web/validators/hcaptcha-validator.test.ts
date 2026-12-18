import { ATTR_ERROR_TYPE } from '@opentelemetry/semantic-conventions';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock, mockReset } from 'vitest-mock-extended';

import type { ServerConfig } from '~/.server/configs';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import type { HCaptchaService } from '~/.server/web/services';
import { DefaultHCaptchaValidator } from '~/.server/web/validators';

const mockLogger = mock<Logger>();

const mockServerConfig = mock<Pick<ServerConfig, 'HCAPTCHA_MAX_SCORE'>>();
const mockHCaptchaService = mock<HCaptchaService>();

describe('DefaultHCaptchaValidator', () => {
  vi.mocked(createLogger).mockReturnValue(mockLogger);
  const serverConfig = mockServerConfig;
  const hCaptchaService = mockHCaptchaService;

  const validator = new DefaultHCaptchaValidator(serverConfig, hCaptchaService);

  beforeEach(() => {
    mockReset(mockLogger);
    mockReset(mockServerConfig);
    mockReset(mockHCaptchaService);
  });

  it('should return isValid: true when the hCaptcha response is valid', async () => {
    serverConfig.HCAPTCHA_MAX_SCORE = 0.9;
    hCaptchaService.verifyHCaptchaResponse.mockResolvedValue({ success: true, score: 0.5 });

    const result = await validator.validateHCaptchaResponse({
      hCaptchaResponse: 'valid-token',
      ipAddress: '127.0.0.1',
    });

    expect(result).toEqual({ isValid: true });
    expect(mockLogger.debug).toHaveBeenCalledWith('Starting hCaptcha response validation', {});
  });

  it('should return isValid: true when the hCaptcha response is missing', async () => {
    const result = await validator.validateHCaptchaResponse({
      hCaptchaResponse: '',
      ipAddress: '127.0.0.1',
    });

    expect(result).toEqual({ isValid: true });
    expect(mockLogger.warn).toHaveBeenCalledWith('hCaptcha response not found; gracefully passing validation', {});
  });

  it('should return isValid: true when the hCaptcha response is valid without a score', async () => {
    serverConfig.HCAPTCHA_MAX_SCORE = 0.9;
    hCaptchaService.verifyHCaptchaResponse.mockResolvedValue({ success: true });

    const result = await validator.validateHCaptchaResponse({
      hCaptchaResponse: 'valid-token',
      ipAddress: '127.0.0.1',
    });

    expect(result).toEqual({ isValid: true });
  });

  it('should return isValid: false when hCaptcha verification returns success: false with client error codes', async () => {
    serverConfig.HCAPTCHA_MAX_SCORE = 0.9;
    hCaptchaService.verifyHCaptchaResponse.mockResolvedValue({
      success: false,
      errorCodes: ['invalid-input-response', 'already-seen-response'],
    });

    const result = await validator.validateHCaptchaResponse({
      hCaptchaResponse: 'invalid-token',
      ipAddress: '127.0.0.1',
    });

    expect(result).toEqual({
      isValid: false,
      errorMessage: 'hCaptcha response validation failed; hCaptcha verification was unsuccessful.',
    });
    expect(mockLogger.warn).toHaveBeenCalledWith('hCaptcha verification unsuccessful', {
      'cdcp.hcaptcha.error_codes': ['invalid-input-response', 'already-seen-response'],
      [ATTR_ERROR_TYPE]: 'hcaptcha_verification_failed',
    });
  });

  it('should return isValid: false when hCaptcha verification returns success: false without error codes', async () => {
    serverConfig.HCAPTCHA_MAX_SCORE = 0.9;
    hCaptchaService.verifyHCaptchaResponse.mockResolvedValue({ success: false });

    const result = await validator.validateHCaptchaResponse({
      hCaptchaResponse: 'invalid-token',
      ipAddress: '127.0.0.1',
    });

    expect(result).toEqual({
      isValid: false,
      errorMessage: 'hCaptcha response validation failed; hCaptcha verification was unsuccessful.',
    });
    expect(mockLogger.warn).toHaveBeenCalledWith('hCaptcha verification unsuccessful', {
      [ATTR_ERROR_TYPE]: 'hcaptcha_verification_failed',
    });
  });

  it('should fail open and log an error when hCaptcha verification returns a server configuration error code', async () => {
    serverConfig.HCAPTCHA_MAX_SCORE = 0.9;
    hCaptchaService.verifyHCaptchaResponse.mockResolvedValue({
      success: false,
      errorCodes: ['sitekey-secret-mismatch'],
    });

    const result = await validator.validateHCaptchaResponse({
      hCaptchaResponse: 'valid-token',
      ipAddress: '127.0.0.1',
    });

    expect(result).toEqual({ isValid: true });
    expect(mockLogger.error).toHaveBeenCalledWith('hCaptcha verification failed due to server configuration error; gracefully passing validation', {
      'cdcp.hcaptcha.error_codes': ['sitekey-secret-mismatch'],
      [ATTR_ERROR_TYPE]: 'hcaptcha_configuration_error',
    });
    expect(mockLogger.warn).not.toHaveBeenCalled();
  });

  it('should return isValid: false when the hCaptcha score exceeds the threshold', async () => {
    serverConfig.HCAPTCHA_MAX_SCORE = 0.9;
    hCaptchaService.verifyHCaptchaResponse.mockResolvedValue({ success: true, score: 1 });

    const result = await validator.validateHCaptchaResponse({
      hCaptchaResponse: 'valid-token',
      ipAddress: '127.0.0.1',
    });

    expect(result).toEqual({
      isValid: false,
      errorMessage: 'hCaptcha response validation failed; hCaptcha score exceeds threshold.',
    });
    expect(mockLogger.warn).toHaveBeenCalledWith('hCaptcha score exceeds max threshold', {
      'cdcp.hcaptcha.score': 1,
      'cdcp.hcaptcha.max_score': 0.9,
      [ATTR_ERROR_TYPE]: 'hcaptcha_score_exceeded',
    });
  });

  it('should return isValid: true when an error occurs during validation', async () => {
    serverConfig.HCAPTCHA_MAX_SCORE = 0.9;
    hCaptchaService.verifyHCaptchaResponse.mockRejectedValue(new Error('Service unavailable'));

    const result = await validator.validateHCaptchaResponse({
      hCaptchaResponse: 'valid-token',
      ipAddress: '127.0.0.1',
    });

    expect(result).toEqual({ isValid: true });
    expect(mockLogger.warn).toHaveBeenCalledWith('Error during hCaptcha response validation; gracefully passing validation', {
      [ATTR_ERROR_TYPE]: 'hcaptcha_validation_failed',
    });
  });
});
