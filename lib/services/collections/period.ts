/**
 * Billing periods. Pure (no database), shared by the server and the browser.
 *
 * A regular bill covers `periodMonths` whole calendar months starting at (billingYear, billingMonth).
 * Every bill issued before frequencies existed covers one month. Charge rates are always per month.
 */

export const BILLING_FREQUENCIES = [1, 3, 6, 12] as const;
export type BillingFrequency = (typeof BILLING_FREQUENCIES)[number];

export const FREQUENCY_LABEL: Record<BillingFrequency, string> = {
  1: "Monthly",
  3: "Quarterly",
  6: "Half-yearly",
  12: "Yearly",
};

export function toFrequency(v: number | null | undefined): BillingFrequency {
  return BILLING_FREQUENCIES.find((f) => f === v) ?? 1;
}

const FULL = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** Months counted from year 0, so periods can be compared and added. */
export function monthIndex(year: number, month: number): number {
  return year * 12 + (month - 1);
}

export function fromMonthIndex(i: number): { year: number; month: number } {
  return { year: Math.floor(i / 12), month: (((i % 12) + 12) % 12) + 1 };
}

export function monthIndexOfDate(iso: string): number {
  return monthIndex(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)));
}

const short = (i: number) => FULL[fromMonthIndex(i).month - 1].slice(0, 3);

/** "April 2027", "Apr–Jun 2027" or "Oct 2027–Mar 2028". */
export function periodLabel(year: number, month: number, periodMonths = 1): string {
  if (periodMonths <= 1) return `${FULL[month - 1]} ${year}`;
  const from = monthIndex(year, month);
  const to = from + periodMonths - 1;
  const y1 = fromMonthIndex(from).year;
  const y2 = fromMonthIndex(to).year;
  return y1 === y2 ? `${short(from)}–${short(to)} ${y1}` : `${short(from)} ${y1}–${short(to)} ${y2}`;
}

export function monthLabelOf(index: number): string {
  const { year, month } = fromMonthIndex(index);
  return periodLabel(year, month);
}

/** First month of the billing period that contains `index` (periods are counted from the financial year's first month). */
export function periodStart(index: number, frequency: number, fyStartMonth: number): number {
  const offset = (((index - (fyStartMonth - 1)) % frequency) + frequency) % frequency;
  return index - offset;
}

/** The months (1-12) a period can start in, in financial-year order. */
export function periodStartMonths(frequency: number, fyStartMonth: number): number[] {
  return Array.from({ length: 12 / frequency }, (_, i) => ((fyStartMonth - 1 + i * frequency) % 12) + 1);
}

/** `iso` moved back by whole months, keeping the day where the month has it (31 Mar - 1 = 28/29 Feb). */
export function monthsBefore(iso: string, months: number): string {
  const { year, month } = fromMonthIndex(monthIndexOfDate(iso) - months);
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const day = Math.min(Number(iso.slice(8, 10)), last);
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}
