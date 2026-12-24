/**
 * Date rules and wording for society meetings. Pure (no database), shared by the server and the
 * screens. Dates are "YYYY-MM-DD" and times "HH:MM", always India time.
 */

export const FREQUENCIES = [1, 3, 6, 12] as const;
export type Frequency = (typeof FREQUENCIES)[number];
export const REPEAT_BY = ["date", "weekday"] as const;
export type RepeatBy = (typeof REPEAT_BY)[number];
export const AUDIENCES = ["admins", "chosen", "staff", "everyone"] as const;
export type MeetingAudience = (typeof AUDIENCES)[number];
export const DEFAULT_REMIND_DAYS = 7;
export const MAX_REMIND_DAYS = 60;

export const FREQUENCY_LABEL: Record<Frequency, string> = {
  1: "Every month",
  3: "Every 3 months",
  6: "Every 6 months",
  12: "Every year",
};
export const AUDIENCE_LABEL: Record<MeetingAudience, string> = {
  admins: "Only society admins",
  chosen: "Chosen staff or committee members",
  staff: "All staff",
  everyone: "All staff and residents",
};

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const NTH = ["", "first", "second", "third", "fourth", "last"];

const pad = (n: number) => String(n).padStart(2, "0");
const parts = (iso: string) => iso.split("-").map(Number) as [number, number, number];
const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const weekday = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();

/** India's current date and time as "YYYY-MM-DD HH:MM" (comparable as text). */
export function nowIndia(now: Date = new Date()): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 16).replace("T", " ");
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** Which weekday of its month a date is: 1st to 4th, or 5 = last. */
export const weekOfMonth = (iso: string) => Math.ceil(parts(iso)[2] / 7);

/** The k-th repetition after the anchor date (k = 0 is the anchor itself). */
export function occurrence(anchor: string, months: number, repeatBy: RepeatBy, k: number): string {
  const [ay, am, ad] = parts(anchor);
  const total = ay * 12 + (am - 1) + months * k;
  const y = Math.floor(total / 12);
  const m = (total % 12) + 1;
  const last = daysInMonth(y, m);
  let d: number;
  if (repeatBy === "date") {
    d = Math.min(ad, last); // the 31st becomes the month's last day
  } else {
    const first = 1 + ((weekday(anchor) - weekday(`${y}-${pad(m)}-01`) + 7) % 7);
    d = first + 7 * (weekOfMonth(anchor) - 1);
    if (d > last) d -= 7; // only for "last", in a month that has four of them
  }
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** The first repetition later than `after` (if given) that has not started yet. */
export function nextOccurrence(
  plan: { anchorDate: string; frequencyMonths: number; repeatBy: RepeatBy; startTime: string },
  after: string | null,
  now: string
): string {
  for (let k = 0; k < 5000; k++) {
    const d = occurrence(plan.anchorDate, plan.frequencyMonths, plan.repeatBy, k);
    if ((!after || d > after) && `${d} ${plan.startTime.slice(0, 5)}` > now) return d;
  }
  throw new Error("No next meeting date");
}

/** "Every month, on the second Sunday" / "Every month, on day 10" / "Every year, on 31 March" */
export function repeatLabel(anchor: string, months: Frequency, repeatBy: RepeatBy): string {
  const [, m, d] = parts(anchor);
  const every = FREQUENCY_LABEL[months];
  if (repeatBy === "weekday") {
    return `${every}, on the ${NTH[weekOfMonth(anchor)]} ${DAYS[weekday(anchor)]}${months === 12 ? ` of ${MONTHS[m - 1]}` : ""}`;
  }
  if (months === 12) return `${every}, on ${d} ${MONTHS[m - 1]}`;
  return `${every}, on day ${d}${d > 28 ? " (or the month's last day)" : ""}`;
}

/** "11:00 am" */
export function fmtTime(t: string): string {
  const [h, m] = t.split(":").map(Number);
  return `${h % 12 || 12}:${pad(m)} ${h < 12 ? "am" : "pm"}`;
}

/** "Sunday, 10 January 2027" */
export function fmtDay(iso: string): string {
  const [y, m, d] = parts(iso);
  return `${DAYS[weekday(iso)]}, ${d} ${MONTHS[m - 1]} ${y}`;
}

/** "11:00 am" or "11:00 am to 1:00 pm" */
export const fmtTimes = (start: string, end: string | null) => (end ? `${fmtTime(start)} to ${fmtTime(end)}` : fmtTime(start));

/** "Sunday, 10 January 2027, 11:00 am, Clubhouse" */
export const whenWhere = (m: { meetingDate: string; startTime: string; endTime: string | null; venue: string }) =>
  `${fmtDay(m.meetingDate)}, ${fmtTimes(m.startTime, m.endTime)}, ${m.venue}`;

/** "today" / "tomorrow" / "in 5 days" */
export const inDays = (n: number) => (n <= 0 ? "today" : n === 1 ? "tomorrow" : `in ${n} days`);
