/**
 * Date formatting that gives the SAME text on the server and in the browser
 * (fixed locale + fixed timezone), so server-rendered pages never hit a hydration mismatch
 * and every user sees Indian dates/times regardless of their computer's settings.
 */
const IST = "Asia/Kolkata";

const dateFmt = new Intl.DateTimeFormat("en-IN", { timeZone: IST, day: "2-digit", month: "short", year: "numeric" });
const timeFmt = new Intl.DateTimeFormat("en-IN", { timeZone: IST, hour: "2-digit", minute: "2-digit", hour12: true });

type DateInput = string | number | Date | null | undefined;

function toDate(v: DateInput): Date | null {
  if (v === null || v === undefined || v === "") return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** "06 Dec 2026" */
export function formatDateIST(v: DateInput, fallback = "—"): string {
  const d = toDate(v);
  return d ? dateFmt.format(d) : fallback;
}

/** "04:30 pm" */
export function formatTimeIST(v: DateInput, fallback = "—"): string {
  const d = toDate(v);
  return d ? timeFmt.format(d) : fallback;
}

/** "06 Dec 2026, 04:30 pm" */
export function formatDateTimeIST(v: DateInput, fallback = "—"): string {
  const d = toDate(v);
  return d ? `${dateFmt.format(d)}, ${timeFmt.format(d)}` : fallback;
}
