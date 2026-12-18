import { describe, expect, it } from 'vitest';

import { DefaultHCaptchaDtoMapper } from '~/.server/web/mappers';

describe('DefaultHCaptchaDtoMapper', () => {
  const mapper = new DefaultHCaptchaDtoMapper();

  it('maps allowlisted error-codes and drops unknown or duplicate upstream strings', () => {
    const result = mapper.mapHCaptchaVerifyResponseEntityToHCaptchaVerifyResponseDto({
      success: false,
      'error-codes': ['invalid-input-response', 'unexpected-upstream-text-123456789', 'invalid-input-response', 'sitekey-secret-mismatch'],
    });

    expect(result).toEqual({
      success: false,
      score: undefined,
      errorCodes: ['invalid-input-response', 'sitekey-secret-mismatch'],
    });
  });

  it('omits errorCodes when no allowlisted error codes are present', () => {
    const result = mapper.mapHCaptchaVerifyResponseEntityToHCaptchaVerifyResponseDto({
      success: false,
      'error-codes': ['unknown-code-with-token=secret'],
    });

    expect(result).toEqual({
      success: false,
      score: undefined,
    });
    expect('errorCodes' in result).toBe(false);
  });
});
