import Decimal from "decimal.js";

/**
 * Exact monetary arithmetic. Money is NEVER handled as a JS number.
 * All amounts travel as decimal strings ("1234.50") and are quantised to 2 dp
 * (ROUND_HALF_UP) at the service boundary to match NUMERIC(14,2).
 */
const Money = Decimal.clone({
  precision: 40,
  rounding: Decimal.ROUND_HALF_UP,
});

export type MoneyInput = string | number | Decimal;

export class MoneyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MoneyError";
  }
}

const MAX_ABS = new Money("999999999999.99"); // NUMERIC(14,2)

/** Parse an incoming value into a Decimal; rejects NaN / Infinity / >2 dp strings. */
export function parseMoney(value: MoneyInput, field = "amount"): Decimal {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new MoneyError(`${field} is not a finite number`);
    value = String(value);
  }
  const str = value instanceof Decimal ? value.toString() : String(value).trim();
  if (!/^-?\d+(\.\d+)?$/.test(str)) {
    throw new MoneyError(`${field} is not a valid decimal number`);
  }
  const d = new Money(str);
  if (d.decimalPlaces() > 2) {
    throw new MoneyError(`${field} must have at most 2 decimal places`);
  }
  if (d.abs().gt(MAX_ABS)) throw new MoneyError(`${field} exceeds the maximum supported value`);
  return d;
}

export const ZERO = new Money(0);

export function sumMoney(values: Decimal[]): Decimal {
  return values.reduce((acc, v) => acc.plus(v), new Money(0));
}

/** Canonical 2-dp string for storing into NUMERIC(14,2). */
export function fmt(d: Decimal): string {
  return d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
}

export function money(value: MoneyInput): Decimal {
  return new Money(value instanceof Decimal ? value.toString() : value);
}
