import { Redacted } from 'effect';
import { Response } from 'undici';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock, mockReset } from 'vitest-mock-extended';

import type { ServerConfig } from '~/.server/configs';
import type { HttpClient } from '~/.server/http/http-client';
import { createLogger } from '~/.server/logging';
import type { Logger } from '~/.server/logging';
import { DefaultHCaptchaRepository } from '~/.server/web/repositories/hcaptcha-repository';
import { ErrorCodes } from '~/errors/error-codes';

const mockLogger = mock<Logger>();
const mockServerConfig = mock<Pick<ServerConfig, 'HCAPTCHA_SECRET_KEY' | 'HCAPTCHA_SITE_KEY' | 'HCAPTCHA_VERIFY_URL' | 'HEALTH_PLACEHOLDER_REQUEST_VALUE' | 'HTTP_PROXY_URL'>>();
const mockHttpClient = mock<HttpClient>();

describe('DefaultHCaptchaRepository', () => {
  let repository: DefaultHCaptchaRepository;

  beforeEach(() => {
    mockReset(mockLogger);
    mockReset(mockServerConfig);
    mockReset(mockHttpClient);
    vi.mocked(createLogger).mockReturnValue(mockLogger);

    mockServerConfig.HCAPTCHA_SECRET_KEY = Redacted.make('synthetic-hcaptcha-secret');
    mockServerConfig.HCAPTCHA_SITE_KEY = 'synthetic-hcaptcha-sitekey';
    mockServerConfig.HCAPTCHA_VERIFY_URL = 'https://hcaptcha.example.test/siteverify';
    mockServerConfig.HEALTH_PLACEHOLDER_REQUEST_VALUE = 'synthetic-health-token';
    mockServerConfig.HTTP_PROXY_URL = 'http://proxy.example.test:8080';

    repository = new DefaultHCaptchaRepository(mockServerConfig, mockHttpClient);
  });

  it('sends verification values without transport retries, with timeout/proxy, and omits secrets from diagnostics', async () => {
    mockHttpClient.instrumentedFetch.mockResolvedValueOnce(
      new Response('upstream failure', {
        status: 500,
        statusText: 'Internal Server Error',
      }),
    );

    await expect(
      repository.verifyHCaptchaResponse({
        hCaptchaResponse: 'synthetic-response-token',
        ipAddress: '192.0.2.10',
      }),
    ).rejects.toMatchObject({ errorCode: ErrorCodes.API_CAPTCHA_VERIFY_FAILED, message: 'hCaptcha verification call failed.' });

    const [metricPrefix, url, options] = mockHttpClient.instrumentedFetch.mock.calls[0] ?? [];

    expect(metricPrefix).toBe('http.client.hcaptcha.posts');
    expect(url).toBe('https://hcaptcha.example.test/siteverify');
    expect(url).not.toContain('synthetic-hcaptcha-secret');
    expect(url).not.toContain('synthetic-response-token');
    expect(options?.method).toBe('POST');
    expect(options?.headers).toEqual({ 'Content-Type': 'application/x-www-form-urlencoded' });
    expect(options?.proxyUrl).toBe('http://proxy.example.test:8080');
    expect(options?.signal).toBeInstanceOf(AbortSignal);
    expect(options?.retryOptions).toEqual({ retryOnTransportError: false });

    const body = new URLSearchParams(String(options?.body));
    expect(body.get('sitekey')).toBe('synthetic-hcaptcha-sitekey');
    expect(body.get('secret')).toBe('synthetic-hcaptcha-secret');
    expect(body.get('response')).toBe('synthetic-response-token');
    expect(body.get('remoteip')).toBe('192.0.2.10');

    const diagnostics = JSON.stringify([...mockLogger.trace.mock.calls, ...mockLogger.warn.mock.calls, ...mockLogger.error.mock.calls]);
    expect(diagnostics).not.toContain('synthetic-hcaptcha-secret');
    expect(diagnostics).not.toContain('synthetic-response-token');
    expect(diagnostics).not.toContain('192.0.2.10');
    expect(diagnostics).not.toContain('upstream failure');
  });

  it('returns parsed success: false payloads with token error-codes so health checks stay green', async () => {
    mockHttpClient.instrumentedFetch.mockResolvedValueOnce(
      Response.json({
        success: false,
        'error-codes': ['invalid-input-response'],
      }),
    );

    await expect(repository.checkHealth()).resolves.toBeUndefined();
  });

  it.each(['invalid-input-secret', 'missing-input-secret', 'sitekey-secret-mismatch'])('throws in checkHealth() when hCaptcha reports server configuration error %s', async (errorCode) => {
    mockHttpClient.instrumentedFetch.mockResolvedValueOnce(
      Response.json({
        success: false,
        'error-codes': [errorCode],
      }),
    );

    await expect(repository.checkHealth()).rejects.toMatchObject({
      errorCode: ErrorCodes.API_CAPTCHA_VERIFY_FAILED,
      message: 'hCaptcha health check failed due to server configuration error.',
    });
  });

  it.each([
    ['missing success boolean', { score: 0.1 }],
    ['non-boolean success', { success: 'true' }],
    ['non-finite score', { success: true, score: '0.5' }],
    ['non-array error-codes', { success: false, 'error-codes': 'invalid-input-response' }],
  ])('throws when hCaptcha returns a malformed 200 payload (%s)', async (_label, payload) => {
    mockHttpClient.instrumentedFetch.mockResolvedValueOnce(Response.json(payload));

    await expect(
      repository.verifyHCaptchaResponse({
        hCaptchaResponse: 'synthetic-response-token',
      }),
    ).rejects.toMatchObject({
      errorCode: ErrorCodes.API_CAPTCHA_VERIFY_FAILED,
      message: 'hCaptcha verification response was malformed.',
    });
  });
});
