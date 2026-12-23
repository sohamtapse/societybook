import { eq, sql } from "drizzle-orm";
import { societySettings } from "@/db/schema";
import { AccountingError } from "@/lib/accounting/errors";
import type { DbOrTx, DbTx } from "@/lib/services/accounting/types";
import { getFlatLabels } from "./common";
import { FREQUENCY_LABEL, monthLabelOf, periodStart, toFrequency, type BillingFrequency } from "./period";

export interface BillingCycle {
  frequency: BillingFrequency;
  fyStartMonth: number;
}

/** How often the society bills, and the month its periods are counted from. */
export async function getBillingCycle(conn: DbOrTx, societyId: string): Promise<BillingCycle> {
  const [s] = await conn
    .select({ f: societySettings.billingFrequencyMonths, m: societySettings.financialYearStartMonth })
    .from(societySettings)
    .where(eq(societySettings.societyId, societyId))
    .limit(1);
  return { frequency: toFrequency(s?.f), fyStartMonth: s?.m ?? 4 };
}

/** Billing runs and changes of frequency take turns (held until the transaction ends). */
export async function lockBillingRuns(tx: DbTx, societyId: string) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${societyId + ":billing-run"}, 0))`);
}

/**
 * A new frequency may start only where a new period starts, so no month is billed twice or missed:
 * e.g. monthly bills up to May block a change to quarterly until June is billed. Caller holds
 * lockBillingRuns.
 */
export async function assertCycleChangeAllowed(tx: DbTx, societyId: string, next: BillingCycle) {
  if (next.frequency === 1) return;
  const res = await tx.execute(sql`
    SELECT flat_id, MAX(billing_year * 12 + billing_month - 1 + period_months - 1)::int AS last
    FROM maintenance_demands
    WHERE society_id = ${societyId} AND status <> 'cancelled' AND demand_type = 'regular'
    GROUP BY flat_id`);
  const rows = res.rows as Array<{ flat_id: string; last: number }>;
  if (!rows.length) return;
  const latest = Math.max(...rows.map((r) => r.last));
  const start = periodStart(latest, next.frequency, next.fyStartMonth);
  const end = start + next.frequency - 1;
  // Flats last billed before this period can still be billed for all of it.
  const part = rows.filter((r) => r.last >= start && r.last < end);
  if (!part.length) return;
  const earliest = Math.min(...part.map((r) => r.last));
  const names = (await getFlatLabels(tx, societyId, part.slice(0, 3).map((r) => r.flat_id))).map((f) => f.label);
  const label = FREQUENCY_LABEL[next.frequency].toLowerCase();
  throw new AccountingError(
    `Can't change to ${label} billing yet: ${part.length} flat${part.length === 1 ? " is" : "s are"} billed only up to ` +
      `${monthLabelOf(earliest)} (${names.join(", ")}${part.length > names.length ? ", …" : ""}). ` +
      `Bill every flat up to ${monthLabelOf(end)} first; ${label} bills then start from ${monthLabelOf(end + 1)}`,
    "PERIOD_NOT_COMPLETE",
    409
  );
}
