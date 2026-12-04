import { Option, Redacted } from 'effect';
import { Response } from 'undici';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { DefaultCountryRepositoryServerConfig } from '~/.server/domain/repositories';
import { DefaultCountryRepository, MockCountryRepository } from '~/.server/domain/repositories';
import type { HttpClient } from '~/.server/http/http-client';

const dataSource = vi.hoisted(() => ({
  '@odata.context': 'https://api.example.com/api/data/v9.2/$metadata#esdc_countries',
  value: [
    {
      '@odata.etag': 'W/"00000001"',
      esdc_countryid: '1',
      esdc_nameenglish: 'Canada English',
      esdc_namefrench: 'Canada Français',
      esdc_countrycodealpha3: 'CAN',
    },
    {
      '@odata.etag': 'W/"00000002"',
      esdc_countryid: '2',
      esdc_nameenglish: 'United States English',
      esdc_namefrench: 'États-Unis Français',
      esdc_countrycodealpha3: 'USA',
    },
  ],
}));

vi.mock(import('~/.server/resources/power-platform/country.json'), () => ({
  default: dataSource,
}));

describe('DefaultCountryRepository', () => {
  let serverConfigMock: DefaultCountryRepositoryServerConfig;

  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  beforeEach(() => {
    serverConfigMock = {
      INTEROP_API_BASE_URI: 'https://api.example.com',
      INTEROP_COUNTRY_PATHNAME: '/dental-care/code-list/pp/v1/esdc_countries',
      INTEROP_API_SUBSCRIPTION_KEY: Redacted.make('SUBSCRIPTION_KEY'),
      INTEROP_API_MAX_RETRIES: 10,
      INTEROP_API_BACKOFF_MS: 3,
    };
  });

  it('should return results for listAllCountries call', async () => {
    const responseDataMock = {
      value: [
        {
          '@odata.etag': 'W/"00000001"',
          esdc_countrycodealpha3: 'CAN',
          esdc_countryid: '1',
          esdc_nameenglish: 'Canada English',
          esdc_namefrench: 'Canada Français',
        },
        {
          '@odata.etag': 'W/"00000002"',
          esdc_countrycodealpha3: 'USA',
          esdc_countryid: '2',
          esdc_nameenglish: 'United States English',
          esdc_namefrench: 'États-Unis Français',
        },
      ],
    };

    const httpClientMock = mock<HttpClient>();
    httpClientMock.instrumentedFetch.mockResolvedValue(Response.json(responseDataMock));

    // act
    const repository = new DefaultCountryRepository(serverConfigMock, httpClientMock);
    const actual = await repository.listAllCountries();

    expect(actual).toEqual(responseDataMock.value);
    expect(httpClientMock.instrumentedFetch).toHaveBeenCalledExactlyOnceWith(
      'http.client.interop-api.countries.gets',
      new URL('https://api.example.com/dental-care/code-list/pp/v1/esdc_countries?%24select=esdc_countryid%2Cesdc_nameenglish%2Cesdc_namefrench%2Cesdc_countrycodealpha3&%24filter=statecode+eq+0+and+esdc_enabledentalapplicationportal+eq+true'),
      {
        proxyUrl: serverConfigMock.HTTP_PROXY_URL,
        method: 'GET',
        headers: {
          'Ocp-Apim-Subscription-Key': 'SUBSCRIPTION_KEY',
        },
        retryOptions: {
          backoffMs: 3,
          retries: 10,
          retryConditions: {
            '502': [],
          },
        },
      },
    );
  });

  it('uses the country base URI and subscription key overrides', async () => {
    const httpClientMock = mock<HttpClient>();
    httpClientMock.instrumentedFetch.mockResolvedValue(Response.json({ value: [] }));
    const repository = new DefaultCountryRepository({ ...serverConfigMock, INTEROP_COUNTRY_BASE_URI: 'https://country.example.com/root/', INTEROP_COUNTRY_SUBSCRIPTION_KEY: Redacted.make('COUNTRY_KEY') }, httpClientMock);

    await repository.listAllCountries();

    expect(repository.getMetadata()).toEqual({ countriesUrl: 'https://country.example.com/root/dental-care/code-list/pp/v1/esdc_countries' });
    expect(httpClientMock.instrumentedFetch).toHaveBeenCalledExactlyOnceWith(
      expect.any(String),
      expect.objectContaining({ origin: 'https://country.example.com', pathname: '/root/dental-care/code-list/pp/v1/esdc_countries' }),
      expect.objectContaining({ headers: { 'Ocp-Apim-Subscription-Key': 'COUNTRY_KEY' } }),
    );
  });

  it('should return singular result for findCountryById call', async () => {
    const responseDataMock = {
      value: [
        {
          '@odata.etag': 'W/"00000001"',
          esdc_countrycodealpha3: 'CAN',
          esdc_countryid: '1',
          esdc_nameenglish: 'Canada English',
          esdc_namefrench: 'Canada Français',
        },
      ],
    };

    const httpClientMock = mock<HttpClient>();
    httpClientMock.instrumentedFetch.mockResolvedValue(Response.json(responseDataMock));

    // act
    const repository = new DefaultCountryRepository(serverConfigMock, httpClientMock);
    const actual = await repository.findCountryById('1');

    expect(Option.getOrThrow(actual)).toEqual(responseDataMock.value[0]);
    expect(httpClientMock.instrumentedFetch).toHaveBeenCalledExactlyOnceWith(
      'http.client.interop-api.countries.gets',
      new URL('https://api.example.com/dental-care/code-list/pp/v1/esdc_countries?%24select=esdc_countryid%2Cesdc_nameenglish%2Cesdc_namefrench%2Cesdc_countrycodealpha3&%24filter=statecode+eq+0+and+esdc_enabledentalapplicationportal+eq+true'),
      {
        proxyUrl: serverConfigMock.HTTP_PROXY_URL,
        method: 'GET',
        headers: {
          'Ocp-Apim-Subscription-Key': 'SUBSCRIPTION_KEY',
        },
        retryOptions: {
          backoffMs: 3,
          retries: 10,
          retryConditions: {
            '502': [],
          },
        },
      },
    );
  });
});

describe('MockCountryRepository', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('should get all countries', async () => {
    const repository = new MockCountryRepository();

    const countries = await repository.listAllCountries();

    expect(countries).toEqual([
      {
        '@odata.etag': 'W/"00000001"',
        esdc_countryid: '1',
        esdc_nameenglish: 'Canada English',
        esdc_namefrench: 'Canada Français',
        esdc_countrycodealpha3: 'CAN',
      },
      {
        '@odata.etag': 'W/"00000002"',
        esdc_countryid: '2',
        esdc_nameenglish: 'United States English',
        esdc_namefrench: 'États-Unis Français',
        esdc_countrycodealpha3: 'USA',
      },
    ]);
  });

  it('should handle empty countries data', async () => {
    vi.spyOn(dataSource, 'value', 'get').mockReturnValueOnce([]);

    const repository = new MockCountryRepository();

    const countries = await repository.listAllCountries();

    expect(countries).toEqual([]);
  });

  it('should get a country by id', async () => {
    const repository = new MockCountryRepository();

    const country = await repository.findCountryById('1');

    expect(Option.getOrThrow(country)).toEqual({
      '@odata.etag': 'W/"00000001"',
      esdc_countryid: '1',
      esdc_nameenglish: 'Canada English',
      esdc_namefrench: 'Canada Français',
      esdc_countrycodealpha3: 'CAN',
    });
  });

  it('should return null for non-existent country id', async () => {
    const repository = new MockCountryRepository();

    const country = await repository.findCountryById('non-existent-id');

    expect(Option.isNone(country)).toBe(true);
  });
});
