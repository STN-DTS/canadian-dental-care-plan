import { useCallback } from 'react';

import type { SubmitOptions } from 'react-router';
import { useSubmit } from 'react-router';

import type { ApiSessionAction, ApiSessionRedirectTo } from '~/routes/api/session';

interface ApiSessionSubmitEndFuncArgs {
  action: ExtractStrict<ApiSessionAction, 'end'>;
  locale: AppLocale;
  redirectTo: ApiSessionRedirectTo;
}

interface ApiSessionSubmitExtendFuncArgs {
  action: ExtractStrict<ApiSessionAction, 'extend'>;
}

type ApiSessionSubmitFuncArgs = ApiSessionSubmitEndFuncArgs | ApiSessionSubmitExtendFuncArgs;

export interface ApiSessionExtendResult {
  readonly ok: boolean;
  readonly status: number;
}

/**
 * A custom hook for submitting API requests to the session endpoint.
 */
export function useApiSession(): {
  submit: (args: ApiSessionSubmitFuncArgs) => Promise<ApiSessionExtendResult | undefined>;
} {
  const rrSubmit = useSubmit();

  /**
   * Submits a request to the session API endpoint.
   *
   * @example
   * submit({ action: ApiSessionAction.Extend });
   */
  const submit = useCallback(
    async (args: ApiSessionSubmitFuncArgs): Promise<ApiSessionExtendResult | undefined> => {
      const { action } = args;
      const defaultSubmitOpts: SubmitOptions = { action: '/api/session', encType: 'application/json', method: 'POST', navigate: false };

      switch (action) {
        case 'end': {
          const { locale, redirectTo } = args;
          await rrSubmit({ action, locale, redirectTo }, defaultSubmitOpts);
          return undefined;
        }

        case 'extend': {
          try {
            const response = await fetch('/api/session', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ action }),
            });
            return { ok: response.ok, status: response.status };
          } catch {
            return { ok: false, status: 0 };
          }
        }

        default: {
          throw new Error(`Action '${action}' not implemented`);
        }
      }
    },
    [rrSubmit],
  );

  return { submit };
}
