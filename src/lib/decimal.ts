import DecimalBase from "decimal.js";

export const Decimal = DecimalBase.clone({
  precision: 28,
  rounding: DecimalBase.ROUND_HALF_UP,
});

export type DecimalInstance = InstanceType<typeof Decimal>;
export type DecimalInput = string | DecimalInstance;

export const ZERO = new Decimal("0");
export const ONE = new Decimal("1");

export function d(value: DecimalInput): DecimalInstance {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      throw new Error("Invalid decimal input: empty string");
    }
    const parsed = new Decimal(trimmed);
    if (!parsed.isFinite()) {
      throw new Error(`Invalid non-finite decimal input: ${value}`);
    }
    return parsed;
  }
  if (!value.isFinite()) {
    throw new Error("Invalid non-finite Decimal instance");
  }
  return value;
}

export function addDecimals(a: DecimalInput, b: DecimalInput): string {
  return d(a).plus(d(b)).toString();
}

export function subDecimals(a: DecimalInput, b: DecimalInput): string {
  return d(a).minus(d(b)).toString();
}

export function mulDecimals(a: DecimalInput, b: DecimalInput): string {
  return d(a).times(d(b)).toString();
}

export function divDecimals(a: DecimalInput, b: DecimalInput): string {
  const divisor = d(b);
  if (divisor.isZero()) {
    throw new Error("Division by zero in fixed-point decimal arithmetic");
  }
  return d(a).div(divisor).toString();
}

export function sumDecimals(values: readonly DecimalInput[]): string {
  let acc = ZERO;
  for (const val of values) {
    acc = acc.plus(d(val));
  }
  return acc.toString();
}

export function formatFixed8(value: DecimalInput): string {
  return d(value).toFixed(8);
}

export function formatMoney2(value: DecimalInput): string {
  return d(value).toFixed(2);
}

export function isPositiveDecimal(value: DecimalInput): boolean {
  return d(value).gt(ZERO);
}

export function isNonNegativeDecimal(value: DecimalInput): boolean {
  return d(value).gte(ZERO);
}
