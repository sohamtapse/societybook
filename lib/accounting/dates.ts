/**
 * Timezone-safe calendar date helpers. Dates travel as 'YYYY-MM-DD' strings
 * and are only manipulated through UTC so a server timezone can never shift a day.
 */
export const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE_RE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function toIso(dt: Date): string {
  return dt.toISOString().slice(0, 10);
}

export function parseIso(value: string): Date {
  if (!isValidIsoDate(value)) throw new Error(`Invalid date: ${value}`);
  const [y, m, d] = value.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function addDays(value: string, days: number): string {
  const dt = parseIso(value);
  dt.setUTCDate(dt.getUTCDate() + days);
  return toIso(dt);
}

/** First day of month `monthIndex` (0-based, may overflow years) of `year`. */
export function startOfMonthUtc(year: number, monthIndex: number): Date {
  return new Date(Date.UTC(year, monthIndex, 1));
}

export function lastDayOfMonthUtc(year: number, monthIndex: number): Date {
  return new Date(Date.UTC(year, monthIndex + 1, 0));
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export interface PeriodSpec {
  periodNumber: number;
  name: string;
  startDate: string;
  endDate: string;
}

export interface FinancialYearSpec {
  label: string;
  startDate: string;
  endDate: string;
  periods: PeriodSpec[];
}

/**
 * Builds a 12-month financial year starting on startDay of startMonth (1-based) in startYear.
 * Default India/Maharashtra: 1 April -> 31 March, label "2026-27".
 * Non-1st start days are supported: periods run [day of month .. day before next month's start day].
 */
export function buildFinancialYear(
  startYear: number,
  startMonth = 4,
  startDay = 1
): FinancialYearSpec {
  if (startMonth < 1 || startMonth > 12) throw new Error("Invalid financial year start month");
  if (startDay < 1 || startDay > 28) {
    // restrict to <=28 so every month has the day; avoids drifting period boundaries
    throw new Error("Financial year start day must be between 1 and 28");
  }
  const m0 = startMonth - 1;
  const periods: PeriodSpec[] = [];
  for (let i = 0; i < 12; i++) {
    const s = new Date(Date.UTC(startYear, m0 + i, startDay));
    const nextStart = new Date(Date.UTC(startYear, m0 + i + 1, startDay));
    const e = new Date(nextStart.getTime() - 86400000);
    periods.push({
      periodNumber: i + 1,
      name: `${MONTHS[s.getUTCMonth()]} ${s.getUTCFullYear()}`,
      startDate: toIso(s),
      endDate: toIso(e),
    });
  }
  const startDate = periods[0].startDate;
  const endDate = periods[11].endDate;
  const endYear = parseIso(endDate).getUTCFullYear();
  const label =
    endYear === startYear ? `${startYear}` : `${startYear}-${String(endYear).slice(2)}`;
  return { label, startDate, endDate, periods };
}
