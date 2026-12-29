/** Late penalty terms. Pure (no database), shared by the server and the browser. */

export type PenaltyType = "none" | "fixed" | "percent";

export interface PenaltyTerms {
  type: PenaltyType;
  /** Rupees per bill per late month (fixed) or percent of the unpaid maintenance per month. */
  value: string;
  /** Most one bill can collect in penalties; null = no limit. */
  max: string | null;
  /** The day it was turned on; null when off. */
  from: string | null;
}

/** Highest yearly interest under the Maharashtra model bye-laws; above it the screens warn. */
export const USUAL_YEARLY_LIMIT = 21;

/** Identifies the terms a preview was made with, so changed terms are never charged unseen. */
export function termsKey(t: PenaltyTerms | null): string {
  return t && t.type !== "none" ? `${t.type}:${t.value}:${t.max ?? ""}:${t.from ?? ""}` : "none";
}

/** Percent a year the terms come to on `monthly` rupees of maintenance (null when it cannot be told). */
export function yearlyPercent(type: PenaltyType, value: number, monthly: number): number | null {
  if (!(value > 0)) return null;
  if (type === "percent") return Math.round(value * 1200) / 100;
  if (type === "fixed" && monthly > 0) return Math.round((value / monthly) * 120000) / 100;
  return null;
}
