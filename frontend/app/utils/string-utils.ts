import validatorIsEmail from 'validator/es/lib/isEmail';
import validatorIsEmpty from 'validator/es/lib/isEmpty';
import validatorIsURL from 'validator/es/lib/isURL';

/**
 * Checks whether a string is a valid email address.
 * Uses validator's tree-shakeable `isEmail` ES module.
 *
 * @param value - String to validate.
 * @param options - Optional validator email rules.
 * @returns `true` when the string is a valid email address.
 */
export function isEmail(value: string, options?: validator.IsEmailOptions) {
  return validatorIsEmail(value, options);
}

/**
 * Checks whether a string is empty.
 * Uses validator's tree-shakeable `isEmpty` ES module.
 *
 * @param value - String to validate.
 * @param options - Optional whitespace handling rules.
 * @returns `true` when the string is empty under the supplied rules.
 */
export function isEmpty(value: string, options?: validator.IsEmptyOptions) {
  return validatorIsEmpty(value, options);
}

/**
 * Checks whether a string is a valid URL.
 * Uses validator's tree-shakeable `isURL` ES module.
 *
 * @param value - String to validate.
 * @param options - Optional validator URL rules.
 * @returns `true` when the string is a valid URL.
 */
export function isURL(value: string, options?: validator.IsURLOptions) {
  return validatorIsURL(value, options);
}

/**
 * Expand the given string template using the provided variables.
 * A string template uses handlebar notation to denote placeholders. For example:
 *
 * expandTemplate('{greeting}, {subject}!', { greeting: 'Hello', subject: 'world' }) → 'Hello, world!
 */
export function expandTemplate(template: string, variables: Record<string, string>) {
  return Object.entries(variables).reduce((t, [key, value]) => t.replace(`{${key}}`, value), template);
}

/**
 * Generate a random string using only hex characters.
 */
export function randomHexString(len: number) {
  return randomString(len, '0123456789abcdef');
}

/**
 * Generate a random string using the provided characters, or alphanumeric characters if none are provided.
 */
export function randomString(length: number, allowedChars = '0123456789abcdefghijklmnopqrstuvwxyz') {
  const toRandomChar = () => allowedChars[Math.floor(Math.random() * allowedChars.length)];
  return Array.from({ length }).map(toRandomChar).join('');
}

/**
 * Pads a number with zeros to the left to reach the specified length.
 * If the value is not a number or its length is greater than or equal to maxLength, it returns the value as a string.
 * @param value - The number to pad.
 * @param maxLength - The maximum length of the resulting string.
 * @returns The padded string or the value as a string if it's not a number or its length is already greater than or equal to maxLength.
 */
export const padWithZero = (value: number, maxLength: number) => {
  if (Number.isNaN(value)) {
    return value.toString();
  }

  if (value.toString().length >= maxLength) {
    return value.toString();
  }

  return value.toString().padStart(maxLength, '0');
};

const ALLOWED_INPUT_CHARACTERS = "a-zA-Z0-9(),\\-.'\\u2019\\s\\u00A0ÀÁÂÄÇÈÉÊËÌÍÎÏÒÓÔÖÙÚÛÜÝàáâäçèéêëìíîïòóôöùúûüýÿ";

const invalidInputCharactersRegex = new RegExp(`[^${ALLOWED_INPUT_CHARACTERS}]`, 'g');
const validInputCharactersRegex = new RegExp(`^[${ALLOWED_INPUT_CHARACTERS}]*$`);

/**
 * Checks if the input string contains only valid characters.
 *
 * @param value - The input string to be checked.
 * @returns - Returns true if the input contains only valid characters, otherwise false.
 */
export function isAllValidInputCharacters(value: string): boolean {
  return validInputCharactersRegex.test(value);
}

/**
 * Removes invalid characters from the input string based on a predefined regular expression.
 *
 * @param value - The input string to be filtered.
 * @returns - The filtered string with invalid characters removed.
 */
export function removeInvalidInputCharacters(value: string): string {
  return value.replaceAll(invalidInputCharactersRegex, '');
}

/**
 *
 * @param value - The input string to be checked.
 * @returns - Returns true if the input contains digits, otherwise false.
 */
export function hasDigits(value: string) {
  return /\d/.test(value);
}

/**
 * Normalizes hyphens in the input string by replacing sequences of two or more hyphens with a single hyphen.
 *
 * @param str - The input string to normalize.
 * @returns - The normalized string with sequences of hyphens replaced by a single hyphen.
 */
export function normalizeHyphens(str: string) {
  return str.replaceAll(/-{2,}/g, '-');
}

/**
 * @param value - The whole number percentage (i.e. multiplied by 100) to be formatted
 * @param locale - The Canadian locale to be used for formatting
 * @returns - The number formatted as a percentage in the givenlocale
 */
export function formatPercent(value: number, locale: string) {
  if (!/en|fr/i.test(locale)) {
    throw new Error(`locale must be 'en' or 'fr'`);
  }

  return Intl.NumberFormat(`${locale}-CA`, { style: 'percent' }).format(value / 100);
}

/**
 * Formats strings as a locale-aware Canadian conjunction list.
 *
 * @param values - Readonly strings to format.
 * @param locale - Language code used to build the Canadian locale, such as `en` or `fr`.
 * @returns Values joined using locale-specific list punctuation and conjunctions.
 */
export function formatList(values: readonly string[], locale: string): string;

/**
 * Maps values to display text and formats them as a locale-aware Canadian conjunction list.
 *
 * @param values - Readonly values to format.
 * @param locale - Language code used to build the Canadian locale, such as `en` or `fr`.
 * @param map - Mapper from each value to its display text.
 * @returns Mapped values joined using locale-specific list punctuation and conjunctions.
 */
export function formatList<T>(values: readonly T[], locale: string, map: (value: T) => string): string;

/**
 * Formats values as a locale-aware Canadian conjunction list, optionally mapping them to display text.
 *
 * @param values - Readonly values to format.
 * @param locale - Language code used to build the Canadian locale, such as `en` or `fr`.
 * @param map - Optional mapper from each value to its display text.
 * @returns Mapped values joined using locale-specific list punctuation and conjunctions.
 */
export function formatList<T>(values: readonly T[], locale: string, map?: (value: T) => string): string {
  const formattedValues = map ? values.map(map) : (values as readonly string[]);
  return new Intl.ListFormat(`${locale}-CA`, { style: 'long', type: 'conjunction' }).format(formattedValues);
}

/**
 * Extracts only digits from a string by removing all non-digit characters
 * @param input - The input string to process
 * @returns A string containing only digits (0-9)
 * @example
 * extractDigits("123-456-7890") // returns "1234567890"
 */
export function extractDigits(input: string) {
  return input.match(/\d/g)?.join('') ?? '';
}

/**
 * Normalizes spaces in a string by replacing all whitespace characters
 * (including non-breaking spaces) with regular spaces.
 *
 * @param str - The string to normalize.
 * @returns The normalized string with all spaces replaced by regular spaces.
 */
export function normalizeSpaces(str: string) {
  return str.replaceAll(/[\s\u00A0]/g, ' ');
}

/**
 * Arguments for formatting just the address line
 */
interface FormatAddressLineArguments {
  /** Street address */
  address: string;
  /** Apartment, suite, or unit number */
  apartment?: string;
}

/**
 * Formats an apartment/suite number with the address
 * @param params Address line formatting parameters
 * @returns Formatted address line
 */
export function formatAddressLine({ address, apartment }: FormatAddressLineArguments): string {
  if (!apartment?.trim()) {
    return address;
  }

  // Check if apartment is a simple alphanumeric suite number
  const isSuiteNumber = /^[a-z\d]+$/i.test(apartment.trim());

  return isSuiteNumber ? `${apartment.trim()}-${address}` : `${address} ${apartment.trim()}`;
}

/**
 * Arguments for formatting a complete address
 */
interface FormatAddressArguments {
  /** Street address */
  address: string;

  /** City name */
  city: string;

  /** Country name */
  country: string;

  /** Province or state code (optional) */
  provinceState?: string;

  /** Postal or ZIP code (optional) */
  postalZipCode?: string;

  /** Apartment, suite, or unit number (optional) */
  apartment?: string;

  /**
   * The format of the address
   *
   * - `standard`: The standard address format, with the address line, city, province/state, postal/zip code, and country.
   * - `alternative`: An alternative address format, with the address line, city, province/state, postal/zip code, and country on separate lines.
   */
  format?: 'standard' | 'alternative';
}

/**
 * Formats an address string based on the provided arguments.
 *
 * @param params Address formatting parameters
 * @returns Formatted address string
 */
export function formatAddress({ address, city, country, provinceState, postalZipCode, apartment, format = 'standard' }: FormatAddressArguments): string {
  const formattedAddressLine = formatAddressLine({ address, apartment });

  // oxfmt-ignore
  const lines = format === 'alternative'
    ? [
      formattedAddressLine,
      [city, provinceState && `, ${provinceState}`].filter(Boolean).join(''),
      postalZipCode,
      country
    ] : [
      formattedAddressLine,
      [city, provinceState && ` ${provinceState}`, postalZipCode && `  ${postalZipCode}`].filter(Boolean).join(''),
      country
    ];

  return lines
    .map((line) => line?.trim())
    .filter(Boolean)
    .join('\n');
}
