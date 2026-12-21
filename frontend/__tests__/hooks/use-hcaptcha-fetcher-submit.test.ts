import { act, renderHook } from '@testing-library/react';

import type { useFetcher } from 'react-router';

import type { ExecuteResponse } from '@hcaptcha/react-hcaptcha';
import type HCaptcha from '@hcaptcha/react-hcaptcha';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HCAPTCHA_READY_TIMEOUT_MS, useHCaptchaFetcherSubmit } from '~/hooks/use-hcaptcha-fetcher-submit';

const mocks = vi.hoisted(() => ({
  useFeature: vi.fn(),
  useHCaptcha: vi.fn(),
  useTranslation: vi.fn(),
}));

vi.mock(import('~/hooks/use-feature'), () => ({ useFeature: mocks.useFeature }));
vi.mock(import('~/hooks/use-hcaptcha'), () => ({ useHCaptcha: mocks.useHCaptcha }));
vi.mock(import('react-i18next'), () => ({ useTranslation: mocks.useTranslation }));

type FetcherLike = Pick<ReturnType<typeof useFetcher>, 'formData' | 'state' | 'submit'>;

function createFetcher(): FetcherLike {
  return {
    formData: undefined,
    state: 'idle',
    submit: vi.fn().mockResolvedValue(undefined),
  } as FetcherLike;
}

function createSubmitEvent(form: HTMLFormElement): React.SyntheticEvent<HTMLFormElement> {
  return {
    currentTarget: form,
    nativeEvent: { submitter: null },
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  } as unknown as React.SyntheticEvent<HTMLFormElement>;
}

function createForm(): HTMLFormElement {
  const form = document.createElement('form');
  const input = document.createElement('input');
  input.name = 'name';
  input.value = 'Ada';
  form.append(input);
  return form;
}

function configureCaptcha(options: { isReady?: boolean; language?: string } = {}) {
  const isReady = options.isReady ?? true;
  const captcha = {
    execute: vi.fn().mockResolvedValue({ key: 'captcha-key', response: 'captcha-token' }),
    isReady: vi.fn().mockReturnValue(isReady),
    resetCaptcha: vi.fn(),
  } as unknown as HCaptcha;
  const captchaRef: { current: HCaptcha | null } = { current: captcha };

  mocks.useFeature.mockReturnValue(true);
  mocks.useHCaptcha.mockReturnValue({ captchaRef, sitekey: 'test-site-key' });
  mocks.useTranslation.mockReturnValue({ i18n: { language: options.language ?? 'en' } });

  return { captcha, captchaRef };
}

describe('useHCaptchaFetcherSubmit', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('should add the hCaptcha response to the submitted form data', async () => {
    const { captcha } = configureCaptcha();
    const fetcher = createFetcher();
    const { result } = renderHook(() => useHCaptchaFetcherSubmit(fetcher));

    await act(async () => await result.current.handleSubmit(createSubmitEvent(createForm())));

    const submittedData = vi.mocked(fetcher.submit).mock.calls[0]?.[0] as FormData;
    expect(submittedData.get('name')).toBe('Ada');
    expect(submittedData.get('h-captcha-response')).toBe('captcha-token');
    expect(captcha.resetCaptcha).toHaveBeenCalledOnce();
  });

  it('should preserve the enriched form data when onSubmit returns undefined', async () => {
    configureCaptcha();
    const fetcher = createFetcher();
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() => useHCaptchaFetcherSubmit(fetcher, { onSubmit }));

    await act(async () => await result.current.handleSubmit(createSubmitEvent(createForm())));

    const callbackData = onSubmit.mock.calls[0]?.[0].data as FormData;
    const submittedData = vi.mocked(fetcher.submit).mock.calls[0]?.[0] as FormData;
    expect(callbackData.get('h-captcha-response')).toBe('captcha-token');
    expect(submittedData).toBe(callbackData);
  });

  it('should reset the captcha instance used for an in-progress execution', async () => {
    const { captcha, captchaRef } = configureCaptcha();
    vi.mocked(captcha.execute).mockImplementationOnce(async () => {
      captchaRef.current = null;
      return await Promise.resolve({ key: 'captcha-key', response: 'captcha-token' });
    });
    const fetcher = createFetcher();
    const { result } = renderHook(() => useHCaptchaFetcherSubmit(fetcher));

    await act(async () => await result.current.handleSubmit(createSubmitEvent(createForm())));

    expect(captcha.resetCaptcha).toHaveBeenCalledOnce();
    expect(fetcher.submit).toHaveBeenCalledOnce();
  });

  it('should continue without a token and drop any stale DOM token when hCaptcha execution rejects', async () => {
    const { captcha } = configureCaptcha();
    vi.mocked(captcha.execute).mockRejectedValueOnce(new Error('Captcha failed'));
    const form = createForm();
    const staleTokenInput = document.createElement('textarea');
    staleTokenInput.name = 'h-captcha-response';
    staleTokenInput.value = 'stale-token';
    form.append(staleTokenInput);

    const fetcher = createFetcher();
    const { result } = renderHook(() => useHCaptchaFetcherSubmit(fetcher));

    await act(async () => await result.current.handleSubmit(createSubmitEvent(form)));

    const submittedData = vi.mocked(fetcher.submit).mock.calls[0]?.[0] as FormData;
    expect(submittedData.has('h-captcha-response')).toBe(false);
    expect(captcha.resetCaptcha).toHaveBeenCalledOnce();
    expect(fetcher.submit).toHaveBeenCalledOnce();
  });

  it('should wait for onReady before executing when submitted before the SDK finishes loading', async () => {
    const { captcha } = configureCaptcha({ isReady: false });
    const fetcher = createFetcher();
    const { result } = renderHook(() => useHCaptchaFetcherSubmit(fetcher));

    let submission: Promise<void> | undefined;
    act(() => {
      submission = result.current.handleSubmit(createSubmitEvent(createForm()));
    });

    // Must not call execute() on an unready widget (triggers v2.2.0 undefined SDK capture bug).
    expect(captcha.execute).not.toHaveBeenCalled();

    await act(async () => {
      vi.mocked(captcha.isReady).mockReturnValue(true);
      result.current.hCaptchaProps.onReady?.();
      await submission;
    });

    expect(captcha.execute).toHaveBeenCalledOnce();
    const submittedData = vi.mocked(fetcher.submit).mock.calls[0]?.[0] as FormData;
    expect(submittedData.get('h-captcha-response')).toBe('captcha-token');
  });

  it('should fail open without calling execute() or hanging when widget script load fails', async () => {
    const { captcha } = configureCaptcha({ isReady: false });
    const fetcher = createFetcher();
    const { result } = renderHook(() => useHCaptchaFetcherSubmit(fetcher));

    const form = createForm();
    const staleTokenInput = document.createElement('textarea');
    staleTokenInput.name = 'h-captcha-response';
    staleTokenInput.value = 'stale-token';
    form.append(staleTokenInput);

    let submission: Promise<void> | undefined;
    act(() => {
      submission = result.current.handleSubmit(createSubmitEvent(form));
    });

    await act(async () => {
      result.current.hCaptchaProps.onError?.('script-error');
      await submission;
    });

    expect(captcha.execute).not.toHaveBeenCalled();
    const submittedData = vi.mocked(fetcher.submit).mock.calls[0]?.[0] as FormData;
    expect(submittedData.has('h-captcha-response')).toBe(false);
    expect(fetcher.submit).toHaveBeenCalledOnce();
  });

  it('should fail open after HCAPTCHA_READY_TIMEOUT_MS if the SDK never becomes ready', async () => {
    vi.useFakeTimers({ now: Temporal.Instant.from('2026-12-20T12:00:00Z') });
    const { captcha } = configureCaptcha({ isReady: false });
    const fetcher = createFetcher();
    const { result } = renderHook(() => useHCaptchaFetcherSubmit(fetcher));

    let submission: Promise<void> | undefined;
    act(() => {
      submission = result.current.handleSubmit(createSubmitEvent(createForm()));
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(HCAPTCHA_READY_TIMEOUT_MS);
      await submission;
    });

    expect(captcha.execute).not.toHaveBeenCalled();
    expect(fetcher.submit).toHaveBeenCalledOnce();
    expect(result.current.isSubmitting).toBe(false);
  });

  it('should not submit an abandoned form if unmounted while hCaptcha execution is pending', async () => {
    let rejectExecute: ((reason?: unknown) => void) | undefined;
    const { captcha } = configureCaptcha();
    vi.mocked(captcha.execute).mockImplementationOnce(
      async () =>
        await new Promise<ExecuteResponse>((_resolve, reject) => {
          rejectExecute = reject;
        }),
    );
    const fetcher = createFetcher();
    const { result, unmount } = renderHook(() => useHCaptchaFetcherSubmit(fetcher));

    let submission: Promise<void> | undefined;
    act(() => {
      submission = result.current.handleSubmit(createSubmitEvent(createForm()));
    });

    await vi.waitFor(() => {
      expect(captcha.execute).toHaveBeenCalledOnce();
    });

    unmount();

    await act(async () => {
      rejectExecute?.(new Error('hcaptcha-unmounted'));
      await submission;
    });

    expect(fetcher.submit).not.toHaveBeenCalled();
  });

  it('should expose active locale via hCaptchaProps.languageOverride', () => {
    configureCaptcha({ language: 'fr' });
    const fetcher = createFetcher();
    const { result } = renderHook(() => useHCaptchaFetcherSubmit(fetcher));

    expect(result.current.hCaptchaProps).toMatchObject({
      languageOverride: 'fr',
      sitekey: 'test-site-key',
      size: 'invisible',
    });
  });
});
