import { useMemo } from 'react';

import { invariant } from '@dts-stn/invariant';

import { padWithZero } from '~/utils/string-utils';

// ---------------------------------------------------------------------------
// Validation & Parsing
// ---------------------------------------------------------------------------

/**
 * Validates and parses an ISO calendar date string (`YYYY-MM-DD`) using Temporal.
 * Rejects nonexistent calendar dates (such as `2024-02-30`) instead of clamping.
 */
export function isValidDateString(date: string): { valid: true; date: Temporal.PlainDate } | { valid: false; error: RangeError } {
  try {
    return { valid: true, date: Temporal.PlainDate.from(date, { overflow: 'reject' }) };
  } catch (error) {
    if (!(error instanceof RangeError)) {
      throw error;
    }

    return { valid: false, error };
  }
}

/**
 * Validates and parses an ISO timestamp string with an explicit UTC offset or `Z` using Temporal.
 */
export function isValidDateTimeString(dateTime: string): { valid: true; date: Temporal.Instant } | { valid: false; error: RangeError } {
  try {
    return { valid: true, date: Temporal.Instant.from(dateTime) };
  } catch (error) {
    if (!(error instanceof RangeError)) {
      throw error;
    }

    return { valid: false, error };
  }
}

/**
 * Validates whether a given string is a recognized IANA time zone identifier.
 *
 * @param timeZone Time zone identifier to validate (e.g. `America/Toronto`, `UTC`, `Canada/Eastern`).
 * @returns `true` if the time zone is valid; otherwise `false`.
 */
export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone });
    return true;
  } catch {
    return false;
  }
}

/**
 * Parses a validated `YYYY-MM-DD` calendar date string without applying a time zone.
 *
 * @throws {Error} If `date` is not a valid calendar date.
 */
export function parseDateString(date: string) {
  const result = isValidDateString(date);
  invariant(result.valid, `date is invalid [${date}]`);
  return result.date;
}

/**
 * Parses a validated ISO timestamp string without changing its precision.
 *
 * @throws {Error} If `dateTime` is not a valid ISO timestamp.
 */
export function parseDateTimeString(dateTime: string) {
  const result = isValidDateTimeString(dateTime);
  invariant(result.valid, `dateTime is invalid [${dateTime}]`);
  return result.date;
}

/**
 * Parses a date string in `YYYY-MM-DD` format (zero-padding short numeric segments)
 * and returns its zero-padded `year`, `month`, and `day` parts.
 *
 * @param date The date string to parse.
 * @returns An object with `{ year, month, day }`, or an empty object if parsing fails or the date does not exist.
 */
export function extractDateParts(date: string) {
  const normalized = date
    .split('-')
    .map((part, index) => (part.length > 0 ? part.padStart(index === 0 ? 4 : 2, '0') : part))
    .join('-');
  const result = isValidDateString(normalized);

  if (!result.valid) {
    return {};
  }

  const { year, month, day } = result.date;
  return {
    year: padWithZero(year, 4),
    month: padWithZero(month, 2),
    day: padWithZero(day, 2),
  };
}

// ---------------------------------------------------------------------------
// Comparisons & Age Calculations
// ---------------------------------------------------------------------------

/**
 * Returns `true` if the given calendar date is earlier than the current UTC date-time.
 */
export function isPastDate(date: Temporal.PlainDate) {
  return Temporal.PlainDateTime.compare(date.toPlainDateTime(), Temporal.Now.plainDateTimeISO('UTC')) < 0;
}

/**
 * Returns `true` if the given `YYYY-MM-DD` calendar date string is in the past (UTC).
 *
 * @throws {Error} If `date` is not a valid calendar date.
 */
export function isPastDateString(date: string) {
  return isPastDate(parseDateString(date));
}

/**
 * Returns `true` if the given ISO timestamp string is earlier than the current instant.
 *
 * @throws {Error} If `dateTime` is not a valid ISO timestamp.
 */
export function isPastDateTimeString(dateTime: string) {
  return Temporal.Instant.compare(parseDateTimeString(dateTime), Temporal.Now.instant()) < 0;
}

/**
 * Calculates the difference in completed years between a past calendar date and a reference date.
 *
 * @param date Calendar date of birth.
 * @param referenceDate Calendar reference date. Defaults to today's UTC date.
 * @returns Difference in completed years.
 * @throws {Error} If `date` is in the future or `referenceDate` precedes it.
 */
export function getAgeFromDate(date: Temporal.PlainDate, referenceDate: Temporal.PlainDate = Temporal.Now.plainDateISO('UTC')) {
  invariant(isPastDate(date), `date must be in past [${date}]`);
  invariant(Temporal.PlainDate.compare(referenceDate, date) >= 0, `referenceDate [${referenceDate}] must not be earlier than date [${date}]`);
  return date.until(referenceDate, { largestUnit: 'years' }).years;
}

/**
 * Calculates the age in completed years from a `YYYY-MM-DD` date string.
 *
 * @param date Calendar date string (e.g. `2024-01-01`).
 * @param referenceDate Optional reference calendar date string (e.g. `2025-01-01`). Defaults to today's UTC date.
 * @returns Difference in completed years, rounded down.
 * @throws {Error} If `date` or `referenceDate` is invalid, `date` is in the future, or `referenceDate` precedes `date`.
 */
export function getAgeFromDateString(date: string, referenceDate?: string) {
  const result = isValidDateString(date);
  invariant(result.valid, `date is invalid [${date}]`);

  if (!referenceDate) {
    return getAgeFromDate(result.date);
  }

  const reference = isValidDateString(referenceDate);
  invariant(reference.valid, `referenceDate is invalid [${referenceDate}]`);
  return getAgeFromDate(result.date, reference.date);
}

/**
 * Calculates the age in completed years from an ISO timestamp string.
 *
 * @param dateTime ISO timestamp string (e.g. `2024-01-01T00:00:00Z`).
 * @param referenceDateTime Optional reference ISO timestamp string. Defaults to the current instant.
 * @returns Difference in completed years in UTC, rounded down.
 * @throws {Error} If `dateTime` or `referenceDateTime` is invalid, `dateTime` is in the future, or `referenceDateTime` precedes `dateTime`.
 */
export function getAgeFromDateTimeString(dateTime: string, referenceDateTime?: string) {
  const date = parseDateTimeString(dateTime);
  const reference = referenceDateTime ? parseDateTimeString(referenceDateTime) : Temporal.Now.instant();
  invariant(Temporal.Instant.compare(date, Temporal.Now.instant()) < 0, `dateTime must be in past [${dateTime}]`);
  invariant(Temporal.Instant.compare(reference, date) >= 0, `referenceDateTime [${reference}] must not be earlier than dateTime [${date}]`);
  return date.toZonedDateTimeISO('UTC').until(reference.toZonedDateTimeISO('UTC'), { largestUnit: 'years' }).years;
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

const DAY_ORDINAL_SUFFIXES: Record<AppLocale, Partial<Record<Intl.LDMLPluralRule, string>>> = {
  en: { one: 'st', two: 'nd', few: 'rd', other: 'th' },
  fr: { one: 'er' },
};

const longDateFormatters = new Map<AppLocale, Intl.DateTimeFormat>();
const ordinalPluralRules = new Map<AppLocale, Intl.PluralRules>();

function getLongDateFormatter(lang: AppLocale) {
  let formatter = longDateFormatters.get(lang);

  if (!formatter) {
    formatter = new Intl.DateTimeFormat(`${lang}-CA`, { dateStyle: 'long' });
    longDateFormatters.set(lang, formatter);
  }

  return formatter;
}

function getOrdinalPluralRules(lang: AppLocale) {
  let rules = ordinalPluralRules.get(lang);

  if (!rules) {
    rules = new Intl.PluralRules(`${lang}-CA`, { type: 'ordinal' });
    ordinalPluralRules.set(lang, rules);
  }

  return rules;
}

type DayPartType = Extract<keyof Intl.DateTimeFormatPartTypesRegistry, 'day'>;
type DayPartT = { type: DayPartType; value: string };

/** Returns a formatted `day` part with its localized calendar-day ordinal suffix. */
function applyDayOrdinalSuffix(part: DayPartT, lang: AppLocale) {
  const category = getOrdinalPluralRules(lang).select(Number(part.value));
  return part.value + (DAY_ORDINAL_SUFFIXES[lang][category] ?? '');
}

/** Formats a Temporal value with a localized ordinal suffix appended to the `day` part. */
function formatDayWithOrdinal(formatter: Intl.DateTimeFormat, value: Temporal.PlainDate | Temporal.Instant, lang: AppLocale) {
  return formatter
    .formatToParts(value)
    .map((part) => (part.type === 'day' ? applyDayOrdinalSuffix({ ...part, type: part.type }, lang) : part.value))
    .join('');
}

export type ToLocaleDateStringOptions = {
  /** IANA time zone (e.g. `UTC`, `America/Toronto`) used to resolve an `Instant` to a calendar date. Ignored for `PlainDate`. */
  timeZone?: string;
  /** When `true`, adds an ordinal suffix to the day (`January 1st, 2024`, `1er janvier 2024`). French only applies it to the 1st. */
  ordinal?: boolean;
};

/**
 * Formats a calendar date or an instant as a long Canadian date.
 *
 * @param date Calendar date or instant to format. Calendar dates never shift time zones.
 * @param locale Language code. Supported values are `en` and `fr` (case-insensitive).
 * @param options Optional `timeZone` and `ordinal` settings.
 * @returns Localized long date, such as `January 15, 2024` or `15 janvier 2024`.
 * @throws {Error} If `locale` is not `en` or `fr`.
 * @example
 * const date = Temporal.PlainDate.from('2024-01-01');
 * toLocaleDateString(date, 'en'); // "January 1, 2024"
 * toLocaleDateString(date, 'en', { ordinal: true }); // "January 1st, 2024"
 * toLocaleDateString(date, 'fr', { ordinal: true }); // "1er janvier 2024"
 */
export function toLocaleDateString(date: Temporal.PlainDate | Temporal.Instant, locale: string, options?: ToLocaleDateStringOptions) {
  invariant(/^(en|fr)$/i.test(locale), `Canadian locale is invalid [${locale}]`);
  const lang = locale.toLowerCase() as AppLocale;
  const calendarDate = date instanceof Temporal.Instant ? date.toZonedDateTimeISO(options?.timeZone ?? 'UTC').toPlainDate() : date;
  const formatter = getLongDateFormatter(lang);
  return options?.ordinal ? formatDayWithOrdinal(formatter, calendarDate, lang) : formatter.format(calendarDate);
}

export type ToLocaleStringOptions = {
  /** IANA time zone (e.g. `UTC`, `Canada/Eastern`). Defaults to `UTC`. */
  timeZone?: string;
  /** When `true`, adds an ordinal suffix to the day (`July 1st, 2024 at 7:15 p.m. EDT`, `1er juillet 2024 à 19 h 15 HAE`). French only applies it to the 1st. */
  ordinal?: boolean;
};

/**
 * Formats an instant as a localized Canadian date and time with a short time zone abbreviation.
 *
 * @param date Instant to format.
 * @param locale Language code. Supported values are `en` and `fr` (case-insensitive).
 * @param options Optional `timeZone` and `ordinal` settings. `timeZone` defaults to `UTC`.
 * @returns Localized date and time string, such as `July 15, 2024 at 7:15 p.m. EDT`.
 * @throws {Error} If `locale` is not `en` or `fr`.
 * @example
 * const instant = Temporal.Instant.from('2024-07-01T23:15:00Z');
 * toLocaleString(instant, 'en', { timeZone: 'Canada/Eastern' }); // "July 1, 2024 at 7:15 p.m. EDT"
 * toLocaleString(instant, 'en', { timeZone: 'Canada/Eastern', ordinal: true }); // "July 1st, 2024 at 7:15 p.m. EDT"
 * toLocaleString(instant, 'fr', { timeZone: 'Canada/Eastern', ordinal: true }); // "1er juillet 2024 à 19 h 15 HAE"
 */
export function toLocaleString(date: Temporal.Instant, locale: string, options?: ToLocaleStringOptions) {
  invariant(/^(en|fr)$/i.test(locale), `Canadian locale is invalid [${locale}]`);
  const lang = locale.toLowerCase() as AppLocale;
  const formatter = new Intl.DateTimeFormat(`${lang}-CA`, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
    timeZone: options?.timeZone ?? 'UTC',
  });
  return options?.ordinal ? formatDayWithOrdinal(formatter, date, lang) : formatter.format(date);
}

/**
 * Returns the current UTC calendar date formatted for the given Canadian locale (e.g. `2020-12-30`).
 */
export function getCurrentDateString(locale: AppLocale = 'en'): string {
  return Temporal.Now.plainDateISO('UTC').toLocaleString(`${locale}-CA`);
}

/**
 * React hook that returns the 12 months of the year formatted for the given Canadian locale.
 *
 * @param locale Language code (e.g. `en`, `fr`).
 * @param format Month display format (`long` by default).
 * @returns Array of `{ index, text }` entries for months 1 through 12.
 */
export function useMonths(locale: string, format: 'numeric' | '2-digit' | 'long' | 'short' | 'narrow' | undefined = 'long') {
  return useMemo(() => {
    return [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((monthIndex) => {
      const date = Temporal.PlainDate.from({ year: 2017, month: monthIndex, day: 1 });
      return {
        index: monthIndex,
        text: date.toLocaleString(`${locale}-CA`, { month: format }),
      };
    });
  }, [format, locale]);
}

// ---------------------------------------------------------------------------
// Clock
// ---------------------------------------------------------------------------

/**
 * Returns the current time in milliseconds since the Unix epoch.
 */
export function nowMs(): number {
  return Temporal.Now.instant().epochMilliseconds;
}
