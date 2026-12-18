import {
  addMonths as addJalaliMonthsToDate,
  format as formatJalali,
  getDate as getJalaliDate,
  getMonth as getJalaliMonth,
  getYear as getJalaliYear,
  parse as parseJalali,
  startOfMonth as startOfJalaliMonth,
} from "date-fns-jalali";

export const IRAN_TIME_ZONE = "Asia/Tehran";
export const MAX_NUMERIC_15_2_CENTS = 999_999_999_999_999;
export const MAX_INSTALLMENT_COUNT = 600;
export const MAX_INTEREST_RATE = 999.99;

const PERSIAN_DIGITS = "۰۱۲۳۴۵۶۷۸۹";

/** Convert 0-9 to Eastern Arabic (Persian) digits. */
export function toPersianDigits(value: string | number): string {
  return String(value).replace(/\d/g, (digit) => PERSIAN_DIGITS[Number(digit)]);
}

/** Normalize Persian/Arabic-Indic digits back to Latin digits. */
export function toLatinDigits(value: string): string {
  return value
    .replace(/[\u06F0-\u06F9]/g, (digit) => String(digit.charCodeAt(0) - 0x06F0))
    .replace(/[\u0660-\u0669]/g, (digit) => String(digit.charCodeAt(0) - 0x0660));
}

/** Parse a strict base-10 decimal with at most two fractional digits. */
export function parseDecimalInput(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const normalized = toLatinDigits(String(value)).trim();
  if (!/^[+-]?(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(normalized)) return null;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Parse a positive safe integer from a number or digit string. */
export function parsePositiveIntegerInput(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const normalized = toLatinDigits(String(value)).trim();
  if (!/^\d+$/.test(normalized)) return null;
  const parsed = Number(normalized);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

/** Parse a positive PostgreSQL serial/integer key without accepting prefixes. */
export function parseDatabaseId(value: unknown): number | null {
  const id = parsePositiveIntegerInput(value);
  return id !== null && id <= 2_147_483_647 ? id : null;
}

/** Convert a supported currency value to its stored 0.01-unit integer. */
export function amountToCents(value: unknown): number | null {
  const amount = parseDecimalInput(value);
  if (amount === null) return null;
  const cents = Math.round(amount * 100);
  return Number.isSafeInteger(cents) ? cents : null;
}

const iranDateFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: IRAN_TIME_ZONE,
  calendar: "gregory",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/**
 * Today's date in Iran, as a Gregorian `YYYY-MM-DD` key.
 * Dates are kept in this ISO form in the database and only rendered in Jalali.
 */
export function getIranTodayISO(date: Date = new Date()): string {
  const parts = iranDateFormatter.formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value || "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/** Parse a `YYYY-MM-DD` Gregorian key as a local date at noon (DST-safe). */
export function parseISODate(value: string | Date | null | undefined): Date {
  if (value instanceof Date) return new Date(value.getTime());
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || "");
  if (!match) return new Date(NaN);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utcDate = new Date(Date.UTC(year, month - 1, day));
  if (
    utcDate.getUTCFullYear() !== year ||
    utcDate.getUTCMonth() !== month - 1 ||
    utcDate.getUTCDate() !== day
  ) {
    return new Date(NaN);
  }
  return new Date(year, month - 1, day, 12, 0, 0, 0);
}

/** Format a Date as a Gregorian `YYYY-MM-DD` key. */
export function toISODate(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** Jalali date (`yyyy-MM-dd`, Latin digits) for the given date / ISO key. */
export function getJalaliISODate(
  value: string | Date | null | undefined = getIranTodayISO()
): string {
  const source = value === undefined ? getIranTodayISO() : value;
  const date = parseISODate(source);
  if (Number.isNaN(date.getTime())) return "";
  return formatJalali(date, "yyyy-MM-dd");
}

/** First day of the current Jalali month, as a Gregorian ISO key. */
export function getIranMonthStartISO(date: Date = new Date()): string {
  const today = parseISODate(getIranTodayISO(date));
  return toISODate(startOfJalaliMonth(today));
}

/** Add Jalali months to an ISO key and return the resulting Gregorian ISO key. */
export function addJalaliMonthsISO(isoDate: string, months: number): string {
  const date = parseISODate(isoDate);
  if (Number.isNaN(date.getTime())) return "";
  return toISODate(addJalaliMonthsToDate(date, months));
}

/** Add Gregorian days to an ISO key (used for SMS reminder windows). */
export function addDaysISO(isoDate: string, days: number): string {
  const date = parseISODate(isoDate);
  if (Number.isNaN(date.getTime())) return "";
  date.setDate(date.getDate() + days);
  return toISODate(date);
}

/** Jalali date formatted for date inputs / pickers: `۱۴۰۵/۰۱/۰۱`. */
export function formatJalaliInput(
  value: string | Date | null | undefined
): string {
  if (!value) return "";
  const date = parseISODate(value);
  if (Number.isNaN(date.getTime())) return "";
  return toPersianDigits(formatJalali(date, "yyyy/MM/dd"));
}

/**
 * Convert a typed Jalali date (`۱۴۰۵/۰۱/۰۱` or `1405-01-01`) into a Gregorian
 * ISO key. Returns null when the date is invalid.
 */
export function parseJalaliInput(value: string): string | null {
  const normalized = toLatinDigits(value.trim()).replace(/[-–]/g, "/");
  const match = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(normalized);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const padded = `${year}/${String(month).padStart(2, "0")}/${String(day).padStart(2, "0")}`;
  const parsed = parseJalali(padded, "yyyy/MM/dd", new Date(2020, 0, 1, 12));

  if (
    Number.isNaN(parsed.getTime()) ||
    getJalaliYear(parsed) !== year ||
    getJalaliMonth(parsed) !== month - 1 ||
    getJalaliDate(parsed) !== day
  ) {
    return null;
  }

  return toISODate(parsed);
}

/**
 * Accept dates from API clients either as a Gregorian ISO key (what we store)
 * or as a Jalali date typed by a user.
 */
export function normalizeDateInput(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const trimmed = value.trim();
  // Gregorian ISO keys (what we store). Years below 1700 are Jalali dates
  // typed with dashes (e.g. 1403-05-01), so they go through the Jalali parser.
  const latinInput = toLatinDigits(trimmed);
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(latinInput);
  if (iso && Number(iso[1]) >= 1700) {
    return Number.isNaN(parseISODate(latinInput).getTime()) ? null : latinInput;
  }
  return parseJalaliInput(trimmed);
}

export function formatCurrency(amount: number | string): string {
  const num = typeof amount === "string" ? parseFloat(amount) : amount;
  return new Intl.NumberFormat("fa-IR").format(num) + " ریال";
}

export function formatNumber(amount: number | string): string {
  const num = typeof amount === "string" ? parseFloat(amount) : amount;
  return new Intl.NumberFormat("fa-IR").format(num);
}

const jalaliDateFormatter = new Intl.DateTimeFormat("fa-IR", {
  calendar: "persian",
  timeZone: IRAN_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const jalaliLongFormatter = new Intl.DateTimeFormat("fa-IR", {
  calendar: "persian",
  timeZone: IRAN_TIME_ZONE,
  weekday: "long",
  day: "numeric",
  month: "long",
  year: "numeric",
});

const jalaliDateTimeFormatter = new Intl.DateTimeFormat("fa-IR", {
  calendar: "persian",
  timeZone: IRAN_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function toDisplayDate(date: string | Date | null | undefined): Date {
  return typeof date === "string" ? new Date(date) : (date as Date);
}

/** Render any stored date/timestamp as a Solar Hijri date in Iran time. */
export function formatDate(date: string | Date | null | undefined): string {
  if (!date) return "-";
  const d = toDisplayDate(date);
  if (Number.isNaN(d.getTime())) return "-";
  return jalaliDateFormatter.format(d);
}

export function formatDateLong(date: string | Date | null | undefined): string {
  if (!date) return "-";
  const d = toDisplayDate(date);
  if (Number.isNaN(d.getTime())) return "-";
  return jalaliLongFormatter.format(d);
}

/** Render a timestamp with its time, converted to Iran time. */
export function formatDateTime(date: string | Date | null | undefined): string {
  if (!date) return "-";
  const d = toDisplayDate(date);
  if (Number.isNaN(d.getTime())) return "-";
  return jalaliDateTimeFormatter.format(d);
}

function generateCodeSuffix(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("").toUpperCase();
}

export function generateMemberCode(): string {
  return `M${Date.now().toString().slice(-6)}${generateCodeSuffix()}`;
}

export function generateLoanCode(): string {
  return `L${Date.now().toString().slice(-6)}${generateCodeSuffix()}`;
}

/**
 * Calculate a one-time flat interest amount on the full principal. Interest is
 * collected separately when the loan is disbursed; installments repay principal
 * only. Values are rounded up to the smallest stored currency unit (0.01 Rial).
 */
export function calculateInstallments(
  principal: number,
  interestRate: number,
  installmentCount: number
): {
  installmentAmount: number;
  totalPayable: number;
  totalInterest: number;
} {
  if (
    !Number.isFinite(principal) ||
    principal <= 0 ||
    !Number.isFinite(interestRate) ||
    interestRate < 0 ||
    interestRate > MAX_INTEREST_RATE ||
    !Number.isInteger(installmentCount) ||
    installmentCount < 1 ||
    installmentCount > MAX_INSTALLMENT_COUNT
  ) {
    throw new RangeError("Loan amount, interest rate, or installment count is out of range");
  }

  const principalCents = Math.round(principal * 100);
  if (!Number.isSafeInteger(principalCents) || principalCents > MAX_NUMERIC_15_2_CENTS) {
    throw new RangeError("Loan amount exceeds the database numeric range");
  }
  const rateBasisPoints = Math.round(interestRate * 100);
  if (Math.abs(interestRate * 100 - rateBasisPoints) > 1e-8) {
    throw new RangeError("Interest rate supports at most two decimal places");
  }

  const principalBigInt = BigInt(principalCents);
  const interestNumerator = principalBigInt * BigInt(rateBasisPoints);
  const totalInterestCents = Number(
    (interestNumerator + BigInt(9_999)) / BigInt(10_000)
  );
  const totalPayableCents = principalCents + totalInterestCents;
  if (
    !Number.isSafeInteger(totalInterestCents) ||
    !Number.isSafeInteger(totalPayableCents) ||
    totalPayableCents > MAX_NUMERIC_15_2_CENTS
  ) {
    throw new RangeError("Total payable amount exceeds the database numeric range");
  }

  const installmentAmountCents = Math.ceil(principalCents / installmentCount);
  return {
    installmentAmount: installmentAmountCents / 100,
    totalPayable: totalPayableCents / 100,
    totalInterest: totalInterestCents / 100,
  };
}

/** Split principal into installments whose sum is exactly the original amount. */
export function splitAmountIntoInstallments(
  principal: number,
  installmentCount: number
): number[] {
  if (
    !Number.isFinite(principal) ||
    principal <= 0 ||
    !Number.isInteger(installmentCount) ||
    installmentCount < 1 ||
    installmentCount > MAX_INSTALLMENT_COUNT
  ) {
    throw new RangeError("Loan amount or installment count is out of range");
  }
  const totalCents = Math.round(principal * 100);
  if (!Number.isSafeInteger(totalCents) || totalCents > MAX_NUMERIC_15_2_CENTS) {
    throw new RangeError("Loan amount exceeds the database numeric range");
  }
  const baseCents = Math.floor(totalCents / installmentCount);
  const remainderCents = totalCents - baseCents * installmentCount;

  return Array.from(
    { length: installmentCount },
    (_, index) => (baseCents + (index < remainderCents ? 1 : 0)) / 100
  );
}

/** @deprecated Use `addJalaliMonthsISO` for stored dates. */
export function addMonths(date: Date, months: number): Date {
  return addJalaliMonthsToDate(date, months);
}

/** @deprecated Use `formatDate` for Jalali dates in Iran time. */
export function toJalali(date: Date | string): string {
  return formatDate(date);
}

export function cn(...classes: (string | undefined | null | boolean)[]): string {
  return classes.filter(Boolean).join(" ");
}
