import { ZERO, d } from "@/lib/decimal";

function insertThousandsSeparators(integerDigits: string): string {
  return integerDigits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/**
 * Formats a decimal string using fixed-point decimal.js with comma thousands
 * separators and zero IEEE 754 floating-point conversion (AC-28).
 */
export function formatDecimalWithCommas(
  value: string,
  decimals = 2,
  signed = false,
): string {
  const dec = d(value);
  const fixed = dec.toFixed(decimals);
  const isNeg = fixed.startsWith("-");
  const unsigned = isNeg ? fixed.slice(1) : fixed;
  const [intPart = "0", fracPart] = unsigned.split(".");
  const groupedInt = insertThousandsSeparators(intPart);
  const formattedBody = fracPart !== undefined ? `${groupedInt}.${fracPart}` : groupedInt;

  if (isNeg) {
    return `-${formattedBody}`;
  }
  if (signed && dec.gt(ZERO)) {
    return `+${formattedBody}`;
  }
  return formattedBody;
}

export function formatMoneyWithCurrency(
  value: string,
  currency: string,
  signed = false,
): string {
  return `${formatDecimalWithCommas(value, 2, signed)} ${currency}`;
}

export function formatPercent(value: string, signed = false): string {
  return `${formatDecimalWithCommas(value, 2, signed)}%`;
}

export function getToneClass(value: string | null): string {
  if (value === null) {
    return "";
  }
  const dec = d(value);
  if (dec.gt(ZERO)) {
    return "text-[var(--ui-success)] font-bold";
  }
  if (dec.lt(ZERO)) {
    return "text-[var(--ui-danger)] font-bold";
  }
  return "";
}

export function verifyDecompositionIdentity(
  priceReturnPln: string,
  fxImpactPln: string,
  totalPln: string,
): { isValid: boolean; driftPln: string } {
  const drift = d(priceReturnPln).plus(d(fxImpactPln)).minus(d(totalPln)).abs();
  return {
    isValid: drift.lte("0.01"),
    driftPln: drift.toFixed(2),
  };
}

export function formatUtcTimestampLabel(isoString: string | null): string {
  if (!isoString) {
    return "No cached timestamp";
  }
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) {
    return isoString;
  }
  return `${parsed.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}
