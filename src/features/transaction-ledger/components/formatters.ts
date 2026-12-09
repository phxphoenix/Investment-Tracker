import { d } from "@/lib/decimal";

/**
 * Formats a decimal string to 2 decimal places with comma thousands separators
 * using fixed-point decimal.js arithmetic (zero IEEE 754 float conversion).
 */
export function formatMoneyDisplay(value: string, currency?: string): string {
  const fixed = d(value).toFixed(2);
  const [intPartRaw = "0", fracPart = "00"] = fixed.split(".");
  const negative = intPartRaw.startsWith("-");
  const digits = negative ? intPartRaw.slice(1) : intPartRaw;
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const formatted = `${negative ? "-" : ""}${grouped}.${fracPart}`;
  return currency ? `${formatted} ${currency}` : formatted;
}

export function formatFxDisplay(value: string): string {
  return d(value).toFixed(4);
}

export function formatExecutedAtDisplay(isoTimestamp: string): string {
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) {
    return isoTimestamp;
  }
  const yyyy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  const hh = String(date.getUTCHours()).padStart(2, "0");
  const min = String(date.getUTCMinutes()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
}

export function toDatetimeLocalValue(isoTimestamp: string): string {
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) {
    return "2026-12-06T12:00";
  }
  return date.toISOString().slice(0, 16);
}

export function datetimeLocalToIsoUtc(localVal: string): string {
  if (!localVal) {
    return new Date().toISOString();
  }
  // Treat datetime-local value consistently as UTC when no timezone offset is attached
  const normalized = localVal.length === 16 ? `${localVal}:00Z` : localVal;
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) {
    return new Date().toISOString();
  }
  return parsed.toISOString();
}
