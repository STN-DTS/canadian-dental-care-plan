import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { RefObject } from 'react';

import type { useFetcher } from 'react-router';

import type HCaptcha from '@hcaptcha/react-hcaptcha';
import type { HCaptchaProps } from '@hcaptcha/react-hcaptcha';
import { useTranslation } from 'react-i18next';

import { useFeature } from '~/hooks/use-feature';
import { useHCaptcha } from '~/hooks/use-hcaptcha';
import type { UseSafeFetcherSubmitOptions, UseSafeFetcherSubmitResult } from '~/hooks/use-safe-fetcher-submit';
import { useSafeFetcherSubmit } from '~/hooks/use-safe-fetcher-submit';
import { isAppLocale } from '~/utils/locale-utils';

/**
 * Maximum time to wait for the hCaptcha SDK/widget to finish initializing when a user submits
 * immediately after page load. Prevents calling `execute({ async: true })` before the widget is
 * ready (which rejects or hangs indefinitely in `@hcaptcha/react-hcaptcha` v2.2.0 if script
 * loading fails) while keeping the fail-open availability fallback responsive.
 */
export const HCAPTCHA_READY_TIMEOUT_MS = 3_000;

export type HCaptchaWidgetProps = Readonly<Pick<HCaptchaProps, 'languageOverride' | 'onError' | 'onReady' | 'sitekey' | 'size'>>;

export type UseHCaptchaFetcherSubmitResult = Readonly<
  UseSafeFetcherSubmitResult & {
    /** The ref to pass to the `<HCaptcha />` component. */
    hCaptchaRef: RefObject<HCaptcha | null>;

    /** Whether the `hcaptcha` feature is enabled. */
    hCaptchaEnabled: boolean;

    /** The configured public hCaptcha site key. */
    hCaptchaSitekey: string;

    /** Ready-to-spread `<HCaptcha />` props including `size`, `sitekey`, `languageOverride`, `onReady`, and `onError`. */
    hCaptchaProps: HCaptchaWidgetProps;
  }
>;

function isCaptchaInstanceReady(captcha: HCaptcha): boolean {
  if (typeof captcha.isReady === 'function') {
    return captcha.isReady();
  }

  return true;
}

/**
 * Extends safe fetcher submission with optional hCaptcha verification.
 * When enabled and available, waits up to {@link HCAPTCHA_READY_TIMEOUT_MS} for the widget to finish
 * initializing, executes the invisible challenge, and attaches the token as `h-captcha-response`
 * before the optional `onSubmit` callback runs.
 *
 * @example
 * const {
 *   handleSubmit,
 *   isSubmitting,
 *   hCaptchaEnabled,
 *   hCaptchaRef,
 *   hCaptchaProps,
 * } = useHCaptchaFetcherSubmit(fetcher);
 *
 * return (
 *   <form onSubmit={handleSubmit}>
 *     {hCaptchaEnabled && <HCaptcha ref={hCaptchaRef} {...hCaptchaProps} />}
 *     <button type="submit" disabled={isSubmitting}>Submit</button>
 *   </form>
 * );
 */
export function useHCaptchaFetcherSubmit<TFetcher extends Pick<ReturnType<typeof useFetcher>, 'formData' | 'state' | 'submit'>>(fetcher: TFetcher, options?: UseSafeFetcherSubmitOptions): UseHCaptchaFetcherSubmitResult {
  const hCaptchaEnabled = useFeature('hcaptcha');
  const { captchaRef, sitekey } = useHCaptcha();
  const { i18n } = useTranslation();
  const languageOverride = isAppLocale(i18n.language) ? i18n.language : undefined;

  const hasLoadErrorRef = useRef(false);
  const readinessWaitersRef = useRef<Set<(ready: boolean) => void>>(new Set());

  const settleReadinessWaiters = useCallback((ready: boolean) => {
    for (const resolve of readinessWaitersRef.current) {
      resolve(ready);
    }

    readinessWaitersRef.current.clear();
  }, []);

  const handleHCaptchaReady = useCallback(() => {
    hasLoadErrorRef.current = false;
    settleReadinessWaiters(true);
  }, [settleReadinessWaiters]);

  const handleHCaptchaError = useCallback(() => {
    const captcha = captchaRef.current;

    if (!captcha || !isCaptchaInstanceReady(captcha)) {
      hasLoadErrorRef.current = true;
    }

    settleReadinessWaiters(false);
  }, [captchaRef, settleReadinessWaiters]);

  useEffect(() => {
    hasLoadErrorRef.current = false;
  }, [languageOverride, sitekey]);

  useEffect(() => {
    return () => {
      settleReadinessWaiters(false);
    };
  }, [settleReadinessWaiters]);

  const waitForCaptchaReady = useCallback(async (captcha: HCaptcha): Promise<boolean> => {
    if (isCaptchaInstanceReady(captcha)) {
      return true;
    }

    if (hasLoadErrorRef.current) {
      return false;
    }

    return await new Promise<boolean>((resolve) => {
      const onSettled = (ready: boolean) => {
        clearTimeout(timeoutId);
        readinessWaitersRef.current.delete(onSettled);
        resolve(ready);
      };

      const timeoutId = setTimeout(() => {
        readinessWaitersRef.current.delete(onSettled);
        resolve(isCaptchaInstanceReady(captcha));
      }, HCAPTCHA_READY_TIMEOUT_MS);

      readinessWaitersRef.current.add(onSettled);
    });
  }, []);

  const hCaptchaProps = useMemo<HCaptchaWidgetProps>(
    () => ({
      languageOverride,
      onError: handleHCaptchaError,
      onReady: handleHCaptchaReady,
      sitekey,
      size: 'invisible',
    }),
    [handleHCaptchaError, handleHCaptchaReady, languageOverride, sitekey],
  );

  const { onSubmit, ...restOptions } = options ?? {};

  const { isSubmitting, handleSubmit, submitAction } = useSafeFetcherSubmit(fetcher, {
    ...restOptions,
    onSubmit: async ({ event, data }) => {
      const newData = new FormData();

      for (const [key, value] of data.entries()) {
        newData.append(key, value);
      }

      const captcha = captchaRef.current;

      if (hCaptchaEnabled && captcha) {
        const ready = await waitForCaptchaReady(captcha);

        if (ready) {
          try {
            const { response } = await captcha.execute({ async: true });
            newData.set('h-captcha-response', response);
          } catch {
            // Drop any stale DOM token so failed execution falls through as missing rather than invalid.
            newData.delete('h-captcha-response');
          } finally {
            captcha.resetCaptcha();
          }
        } else {
          // Widget failed to load or timed out initializing; drop stale DOM token and fail open cleanly.
          newData.delete('h-captcha-response');
        }
      }

      if (!onSubmit) {
        return newData;
      }

      const result = await onSubmit({ event, data: newData });
      return result ?? newData;
    },
  });

  return {
    handleSubmit,
    hCaptchaEnabled,
    hCaptchaProps,
    hCaptchaRef: captchaRef,
    hCaptchaSitekey: sitekey,
    isSubmitting,
    submitAction,
  };
}
