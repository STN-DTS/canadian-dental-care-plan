import { createElement } from 'react';
import { renderToString } from 'react-dom/server';

import { createInstance } from 'i18next';
import { I18nextProvider, getI18n, setI18n, useTranslation } from 'react-i18next';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { getEnv } from '~/.server/utils/env-utils';
import { getFixedT, getLocale, getLocaleFromParams, initI18n } from '~/.server/utils/locale-utils';

// Keep the real react-i18next implementation so tests can verify global instance isolation and SSR rendering.
vi.unmock(import('react-i18next'));

vi.mock(import('~/.server/utils/env-utils'), () => ({
  getEnv: vi.fn(),
}));

function TestLanguageConsumer() {
  const { i18n } = useTranslation('gcweb');
  return createElement('span', null, i18n.language);
}

describe('locale-utils', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  describe('getLocale()', () => {
    it('should return the locale from the URL if it exists', () => {
      expect(getLocale(new URL('http://localhost:3000/en/home'))).toEqual('en');
      expect(getLocale(new URL('http://localhost:3000/fr/home'))).toEqual('fr');
    });

    it('should return the default locale if there is no locale in the URL', () => {
      expect(getLocale(new URL('http://localhost:3000/'))).toEqual('en');
    });
  });

  describe('getLocaleFromParams', () => {
    it('should return "en" when lang is "en"', () => {
      const params = { lang: 'en' };
      expect(getLocaleFromParams(params)).toBe('en');
    });

    it('should return "fr" when lang is "fr"', () => {
      const params = { lang: 'fr' };
      expect(getLocaleFromParams(params)).toBe('fr');
    });

    it('should return "en" when lang is unsupported', () => {
      const params = { lang: 'es' };
      expect(getLocaleFromParams(params)).toBe('en');
    });

    it('should return "en" when lang is undefined', () => {
      const params = {};
      expect(getLocaleFromParams(params)).toBe('en');
    });
  });

  describe('getFixedT<>()', () => {
    it('should return a t function that uses the detected language', async () => {
      vi.mocked(getEnv, { partial: true }).mockReturnValue({ I18NEXT_DEBUG: false });

      const t = await getFixedT(new URL('http://localhost:3000/'), 'gcweb');

      // GjB :: not sure how else to test this 🤷
      expect(t).toBeDefined();
      expect(typeof t).toEqual('function');
    });
  });

  describe('initI18n<>()', () => {
    it('should initialize i18next with the correct options', async () => {
      vi.mocked(getEnv, { partial: true }).mockReturnValue({ I18NEXT_DEBUG: false });

      const i18n = await initI18n('en', 'gcweb');

      // we only care that the init function respects our env and params
      // (ie: no need to test the statically-set values)
      expect(i18n.options.debug).toEqual(false);
      expect(i18n.options.lng).toEqual('en');
      expect(i18n.options.ns).toEqual(['gcweb']);
    });

    it('should not mutate the global react-i18next singleton and should still render via I18nextProvider', async () => {
      vi.mocked(getEnv, { partial: true }).mockReturnValue({ I18NEXT_DEBUG: false });

      const previousGlobalI18n = getI18n();
      const sentinel = createInstance();
      setI18n(sentinel);

      try {
        const enI18n = await initI18n('en', 'gcweb');
        const frI18n = await initI18n('fr', 'gcweb');
        await getFixedT('fr', 'gcweb');

        expect(getI18n()).toBe(sentinel);
        expect(enI18n).not.toBe(frI18n);

        expect(renderToString(createElement(I18nextProvider, { i18n: enI18n }, createElement(TestLanguageConsumer)))).toBe('<span>en</span>');
        expect(renderToString(createElement(I18nextProvider, { i18n: frI18n }, createElement(TestLanguageConsumer)))).toBe('<span>fr</span>');
      } finally {
        setI18n(previousGlobalI18n);
      }
    });
  });
});
