import { useCallback, useRef } from 'react';

import type HCaptcha from '@hcaptcha/react-hcaptcha';

import { useClientEnv } from '~/hooks/use-client-env';

export interface UseHCaptchaOptions {
  /**
   * Whether to automatically execute the hCaptcha challenge when the widget finishes loading.
   * @default false
   */
  executeOnLoad?: boolean;
}

/**
 * Provides the hCaptcha site key, component ref, and `onLoad` callback.
 *
 * @param options - Optional configuration for the hook.
 * @returns Values needed to configure and execute an hCaptcha component.
 */
export function useHCaptcha({ executeOnLoad = false }: UseHCaptchaOptions = {}) {
  const { HCAPTCHA_SITE_KEY: sitekey } = useClientEnv();
  const captchaRef = useRef<HCaptcha>(null);

  const onLoad = useCallback(() => {
    if (executeOnLoad) {
      captchaRef.current?.execute();
    }
  }, [executeOnLoad]);

  return { captchaRef, onLoad, sitekey };
}
