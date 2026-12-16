import type { Params } from 'react-router';

import { ATTR_URL_PATH } from '@opentelemetry/semantic-conventions';
import type { Namespace } from 'i18next';
import { createInstance } from 'i18next';

import { i18nResources } from '~/.server/i18n-resources';
import { createLogger } from '~/.server/logging';
import { ATTR_CDCP_LOCALE } from '~/.server/logging/log-attributes';
import { getEnv } from '~/.server/utils/env-utils';
import { APP_LOCALES } from '~/utils/locale-utils';

/**
 * Returns a t function that defaults to the language resolved through the request.
 * @see https://www.i18next.com/overview/api#getfixedt
 */
export async function getFixedT<const N extends Namespace>(localeOrRequestUrl: AppLocale | URL, namespaces: N) {
  const locale = typeof localeOrRequestUrl === 'string' ? localeOrRequestUrl : getLocale(localeOrRequestUrl);
  const i18n = await initI18n(locale, namespaces);
  return i18n.getFixedT(locale, namespaces);
}

/**
 * Extracts and returns the locale from the provided request URL.
 *
 * This function analyzes the pathname of the given `requestUrl` to determine the locale. It supports
 * English (`'en'`) and French (`'fr'`). If the pathname does not start with `/en` or `/fr`, the function
 * defaults to English (`'en'`).
 *
 * @param requestUrl - The URL object from which to extract the locale.
 * @returns The detected locale, either `'en'` or `'fr'`. Defaults to `'en'` if no valid locale is found.
 */
export function getLocale(requestUrl: URL): AppLocale {
  const log = createLogger('locale-utils/getLocale');
  const { pathname } = requestUrl;

  if (pathname.startsWith('/en')) {
    log.debug('Locale detected in URL', { [ATTR_CDCP_LOCALE]: 'en', [ATTR_URL_PATH]: pathname });
    return 'en';
  }

  if (pathname.startsWith('/fr')) {
    log.debug('Locale detected in URL', { [ATTR_CDCP_LOCALE]: 'fr', [ATTR_URL_PATH]: pathname });
    return 'fr';
  }

  log.debug('No supported locale detected in URL; using default', { [ATTR_CDCP_LOCALE]: 'en', [ATTR_URL_PATH]: pathname });
  return 'en';
}

/**
 * Extracts and returns the locale from the provided parameters.
 *
 * This function checks the `lang` property in the given `params` object to determine the locale to use.
 * It supports English (`'en'`) and French (`'fr'`). If the `lang` property is not recognized or is
 * not provided, the function defaults to English (`'en'`).
 *
 * @param params - The parameters object containing the `lang` property.
 * @returns The detected locale, either `'en'` or `'fr'`. Defaults to `'en'` if no valid locale is found.
 */
export function getLocaleFromParams(params: Params): AppLocale {
  const log = createLogger('locale-utils/getLocaleFromParams');
  const lang = params.lang;

  if (lang === 'en') {
    log.debug('Locale detected in lang parameter', { [ATTR_CDCP_LOCALE]: 'en' });
    return 'en';
  }

  if (lang === 'fr') {
    log.debug('Locale detected in lang parameter', { [ATTR_CDCP_LOCALE]: 'fr' });
    return 'fr';
  }

  log.debug('No supported locale detected in lang parameter; using default', { [ATTR_CDCP_LOCALE]: 'en' });
  return 'en';
}

/**
 * Initializes the server instance of i18next.
 * @see https://www.i18next.com/overview/api#createinstance
 */
export async function initI18n<const N extends Namespace>(locale: string | undefined, namespaces: N) {
  const log = createLogger('locale-utils/initI18n');
  const { I18NEXT_DEBUG } = getEnv();
  const i18n = createInstance();

  // Do not register `initReactI18next` on server instances: it mutates react-i18next's
  // process-global singleton via `setI18n()`, whereas SSR supplies `i18n` per request via `<I18nextProvider>`.
  await i18n.init({
    appendNamespaceToMissingKey: true,
    debug: I18NEXT_DEBUG,
    defaultNS: 'common',
    fallbackLng: false,
    interpolation: { escapeValue: false },
    lng: locale,
    ns: namespaces,
    preload: APP_LOCALES,
    react: { useSuspense: false },
    resources: i18nResources,
  });

  log.debug('i18next initialization complete');
  return i18n;
}
