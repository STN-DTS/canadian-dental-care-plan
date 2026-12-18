import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { isConfigured, pushErrorEvent, pushFormSubmitEvent, pushPageviewEvent, pushValidationErrorEvent } from '~/utils/adobe-analytics.client';
import { getClientEnv } from '~/utils/env-utils';

/*
 * @vitest-environment jsdom
 */

vi.mock(import('~/utils/env-utils'));

describe('isConfigured', () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  it('should return true if all necessary environment variables are present and are valid URLs', () => {
    vi.mocked(getClientEnv, { partial: true }).mockReturnValue({
      ADOBE_ANALYTICS_JQUERY_SRC: 'https://example.com/jquery.min.js',
      ADOBE_ANALYTICS_SRC: 'https://example.com/adobe-analytics.min.js',
    });
    const result = isConfigured();
    expect(result).toBe(true);
  });

  it('should return false if ADOBE_ANALYTICS_SRC is missing', () => {
    vi.mocked(getClientEnv, { partial: true }).mockReturnValue({
      ADOBE_ANALYTICS_JQUERY_SRC: 'https://example.com/jquery.min.js',
    });
    const result = isConfigured();
    expect(result).toBe(false);
  });

  it('should return false if ADOBE_ANALYTICS_JQUERY_SRC is not a valid URL', () => {
    vi.mocked(getClientEnv, { partial: true }).mockReturnValue({
      ADOBE_ANALYTICS_JQUERY_SRC: 'invalid-url',
      ADOBE_ANALYTICS_SRC: 'https://example.com/adobe-analytics.min.js',
    });
    const result = isConfigured();
    expect(result).toBe(false);
  });

  it('should return false if ADOBE_ANALYTICS_SRC is not a valid URL', () => {
    vi.mocked(getClientEnv, { partial: true }).mockReturnValue({
      ADOBE_ANALYTICS_JQUERY_SRC: 'https://example.com/jquery.min.js',
      ADOBE_ANALYTICS_SRC: 'invalid-url',
    });
    const result = isConfigured();
    expect(result).toBe(false);
  });
});

describe('pushErrorEvent', () => {
  const originalAdobeDataLayer = window.adobeDataLayer;

  beforeEach(() => {
    vi.mocked(getClientEnv, { partial: true }).mockReturnValue({
      ADOBE_ANALYTICS_JQUERY_SRC: 'https://example.com/jquery.min.js',
      ADOBE_ANALYTICS_SRC: 'https://example.com/adobe-analytics.min.js',
    });
  });

  afterEach(() => {
    window.adobeDataLayer = originalAdobeDataLayer;
    vi.resetAllMocks();
  });

  it('does not send an event if window.adobeDataLayer is not defined', () => {
    const spyConsoleWarnSpy = vi.spyOn(console, 'warn').mockImplementationOnce(() => {});

    pushErrorEvent(404);

    expect(spyConsoleWarnSpy).toHaveBeenCalledWith('window.adobeDataLayer is not defined. This could mean your adobe analytics script has not loaded on the page yet.');
  });

  it('does not log exception details when pushing an event fails', () => {
    window.adobeDataLayer = {
      push: () => {
        throw new Error('999999998 999999999 analytics-person@example.invalid analytics-token-canary');
      },
    };
    const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    pushErrorEvent(404);

    expect(consoleWarnSpy).toHaveBeenCalledExactlyOnceWith('An error occurred while pushing an event to Adobe Analytics.');
  });

  it('sends a pushErrorEvent event with the correct pushErrorEvent status code', () => {
    window.adobeDataLayer = { push: vi.fn() };

    pushErrorEvent(404);

    expect(window.adobeDataLayer.push).toHaveBeenCalledWith({
      event: 'error',
      error: { name: '404' },
    });
  });
});

describe('pushPageviewEvent', () => {
  const originalAdobeDataLayer = window.adobeDataLayer;

  beforeEach(() => {
    vi.mocked(getClientEnv, { partial: true }).mockReturnValue({
      ADOBE_ANALYTICS_JQUERY_SRC: 'https://example.com/jquery.min.js',
      ADOBE_ANALYTICS_SRC: 'https://example.com/adobe-analytics.min.js',
    });
  });

  afterEach(() => {
    window.adobeDataLayer = originalAdobeDataLayer;
    vi.resetAllMocks();
  });

  it('does not send an event if window.adobeDataLayer is not defined', () => {
    const spyConsoleWarnSpy = vi.spyOn(console, 'warn').mockImplementationOnce(() => {});

    pushPageviewEvent('https://www.example.com');

    expect(spyConsoleWarnSpy).toHaveBeenCalledWith('window.adobeDataLayer is not defined. This could mean your adobe analytics script has not loaded on the page yet.');
  });

  it('sends a pageLoad event with the correct URL', () => {
    window.adobeDataLayer = { push: vi.fn() };

    pushPageviewEvent('https://www.example.com/about-us');

    expect(window.adobeDataLayer.push).toHaveBeenCalledWith({
      event: 'pageLoad',
      page: { url: 'www.example.com/about-us' },
    });
  });
});

describe('pushValidationErrorEvent', () => {
  const originalAdobeDataLayer = window.adobeDataLayer;

  beforeEach(() => {
    vi.mocked(getClientEnv, { partial: true }).mockReturnValue({
      ADOBE_ANALYTICS_JQUERY_SRC: 'https://example.com/jquery.min.js',
      ADOBE_ANALYTICS_SRC: 'https://example.com/adobe-analytics.min.js',
    });
  });

  afterEach(() => {
    window.adobeDataLayer = originalAdobeDataLayer;
    vi.resetAllMocks();
  });

  it('does not send an event if window.adobeDataLayer is not defined', () => {
    const spyConsoleWarnSpy = vi.spyOn(console, 'warn').mockImplementationOnce(() => {});

    pushValidationErrorEvent([], 'CDCP Online Application');

    expect(spyConsoleWarnSpy).toHaveBeenCalledWith('window.adobeDataLayer is not defined. This could mean your adobe analytics script has not loaded on the page yet.');
  });

  it('sends an error event with the correct area prefix and error name', () => {
    window.adobeDataLayer = { push: vi.fn() };

    pushValidationErrorEvent(['first-name', 'last-name', 'date-picker-date-of-birth-month', 'date-picker-date-of-birth-day', 'date-picker-date-of-birth-year'], 'CDCP Online Application');

    expect(window.adobeDataLayer.push).toHaveBeenCalledWith({
      event: 'error',
      error: {
        name: 'ESDC-EDSC:CDCP Online Application:first-name|last-name|date-picker-date-of-birth-month|date-picker-date-of-birth-day|date-picker-date-of-birth-year',
      },
    });
  });

  it('uses the provided non-application area prefix', () => {
    window.adobeDataLayer = { push: vi.fn() };

    pushValidationErrorEvent(['verification-code-mismatch'], 'CDCP Applicant Profile-Protected');

    expect(window.adobeDataLayer.push).toHaveBeenCalledWith({
      event: 'error',
      error: {
        name: 'ESDC-EDSC:CDCP Applicant Profile-Protected:verification-code-mismatch',
      },
    });
  });

  it('truncates the error name to 255 characters when length exceeds the Adobe Analytics limit', () => {
    window.adobeDataLayer = { push: vi.fn() };

    pushValidationErrorEvent(
      [
        'input-radio-type-of-application-option-0',
        'input-radio-tax-filing-2023-option-0',
        'date-picker-date-of-birth-month',
        'date-picker-date-of-birth-day',
        'date-picker-date-of-birth-year',
        'first-name',
        'last-name',
        'input-radio-marital-status-option-0',
      ],
      'CDCP Online Application',
    );

    expect(window.adobeDataLayer.push).toHaveBeenCalledWith({
      event: 'error',
      error: {
        name: 'ESDC-EDSC:CDCP Online Application:input-radio-type-of-application-option-0|input-radio-tax-filing-2023-option-0|date-picker-date-of-birth-month|date-picker-date-of-birth-day|date-picker-date-of-birth-year|first-name|last-name|input-radio-marital-status-op',
      },
    });
  });
});

describe('pushFormSubmitEvent', () => {
  const originalAdobeDataLayer = window.adobeDataLayer;

  beforeEach(() => {
    vi.mocked(getClientEnv, { partial: true }).mockReturnValue({
      ADOBE_ANALYTICS_JQUERY_SRC: 'https://example.com/jquery.min.js',
      ADOBE_ANALYTICS_SRC: 'https://example.com/adobe-analytics.min.js',
    });
  });

  afterEach(() => {
    window.adobeDataLayer = originalAdobeDataLayer;
    vi.resetAllMocks();
  });

  it('does not send an event if window.adobeDataLayer is not defined', () => {
    const spyConsoleWarnSpy = vi.spyOn(console, 'warn').mockImplementationOnce(() => {});

    pushFormSubmitEvent('my-form', new Map());

    expect(spyConsoleWarnSpy).toHaveBeenCalledWith('window.adobeDataLayer is not defined. This could mean your adobe analytics script has not loaded on the page yet.');
  });

  it('sends a formSubmit event with the correct form name and formatted field values', () => {
    window.adobeDataLayer = { push: vi.fn() };

    pushFormSubmitEvent(
      'ESDC-EDSC:CDCP Communication preferences in MSCA profile',
      new Map([
        ['preferred-language', { elementType: 'radio', value: 'EN' }],
        ['preferred-method', { elementType: 'checkbox', value: 'DIGITAL' }],
      ]),
    );

    expect(window.adobeDataLayer.push).toHaveBeenCalledWith({
      event: 'formSubmit',
      form: {
        name: 'ESDC-EDSC:CDCP Communication preferences in MSCA profile',
        list: 'radio:preferred-language:EN|checkbox:preferred-method:DIGITAL',
      },
    });
  });

  it('sends a formSubmit event with an empty list when no form values are provided', () => {
    window.adobeDataLayer = { push: vi.fn() };

    pushFormSubmitEvent('my-form', new Map());

    expect(window.adobeDataLayer.push).toHaveBeenCalledWith({
      event: 'formSubmit',
      form: {
        name: 'my-form',
        list: '',
      },
    });
  });

  it('does not log exception details when pushing form values fails', () => {
    window.adobeDataLayer = {
      push: () => {
        throw new Error('999999998 999999999 analytics-person@example.invalid analytics-token-canary');
      },
    };
    const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    pushFormSubmitEvent('my-form', new Map());

    expect(consoleWarnSpy).toHaveBeenCalledExactlyOnceWith('An error occurred while pushing an event to Adobe Analytics.');
  });
});
