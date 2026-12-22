import { and, eq, gte, inArray, lte, sql } from "drizzle-orm";
import {
  buildings,
  chartOfAccounts,
  financialYears,
  flats,
  unitTypes,
  voucherSequences,
  wings,
} from "@/db/schema";
import { AccountingError } from "@/lib/accounting/errors";
import type { DbOrTx, DbTx } from "@/lib/services/accounting/types";

/** Today's calendar date in India (bills, receipts and gateway captures are dated in IST). */
export function todayIst(): string {
  return new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
}

export const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

export function monthLabel(year: number, month: number): string {
  return `${MONTH_NAMES[month - 1]} ${year}`;
}

export const SYSTEM_KEYS = [
  "cash",
  "bank",
  "maintenance_receivable",
  "interest_receivable",
  "member_advances",
  "maintenance_income",
  "interest_income",
] as const;
export type SystemKey = (typeof SYSTEM_KEYS)[number];

export type SystemAccounts = Record<SystemKey, string>;

/**
 * The control accounts collections post to (seeded by the accounting setup from the CoA template).
 * Throws a clear setup error if the society has not initialised accounting yet.
 */
export async function getSystemAccounts(conn: DbOrTx, societyId: string): Promise<SystemAccounts> {
  const rows = await conn
    .select({ id: chartOfAccounts.id, key: chartOfAccounts.systemKey, isActive: chartOfAccounts.isActive })
    .from(chartOfAccounts)
    .where(
      and(eq(chartOfAccounts.societyId, societyId), inArray(chartOfAccounts.systemKey, [...SYSTEM_KEYS]))
    );
  const map = new Map(rows.map((r) => [r.key, r.id]));
  const missing = SYSTEM_KEYS.filter((k) => !map.get(k));
  if (missing.length) {
    throw new AccountingError(
      `Accounting is not set up for this society (missing system accounts: ${missing.join(", ")}). ` +
        "Initialise accounting first",
      "ACCOUNTING_NOT_SET_UP",
      422
    );
  }
  return Object.fromEntries(SYSTEM_KEYS.map((k) => [k, map.get(k)!])) as SystemAccounts;
}

/** The financial year covering `date`, which must be open for posting. */
export async function getOpenFinancialYear(conn: DbOrTx, societyId: string, date: string) {
  const [fy] = await conn
    .select()
    .from(financialYears)
    .where(
      and(
        eq(financialYears.societyId, societyId),
        lte(financialYears.startDate, date),
        gte(financialYears.endDate, date)
      )
    )
    .limit(1);
  if (!fy) {
    throw new AccountingError(
      `No financial year covers ${date}. Create the financial year first`,
      "NO_FINANCIAL_YEAR",
      422
    );
  }
  if (fy.status !== "open" && fy.status !== "closing") {
    throw new AccountingError(`Financial year ${fy.label} is closed`, "FY_CLOSED", 422);
  }
  return fy;
}

/**
 * Reserves `count` consecutive numbers in a document series (row-locked counter shared with
 * journal vouchers, so numbers are unique and gap-free under concurrency). Returns the first number.
 * Series keys used here are distinct from journal voucher series.
 */
export async function reserveNumbers(
  tx: DbTx,
  societyId: string,
  financialYearId: string,
  series: string,
  count = 1
): Promise<number> {
  const [seq] = await tx
    .insert(voucherSequences)
    .values({ societyId, financialYearId, series, lastNumber: count })
    .onConflictDoUpdate({
      target: [voucherSequences.societyId, voucherSequences.financialYearId, voucherSequences.series],
      set: { lastNumber: sql`${voucherSequences.lastNumber} + ${count}` },
    })
    .returning({ lastNumber: voucherSequences.lastNumber });
  return seq.lastNumber - count + 1;
}

export function docNumber(prefix: string, fyLabel: string, n: number): string {
  return `${prefix}/${fyLabel}/${String(n).padStart(5, "0")}`;
}

/**
 * Row-locks flats (in id order => no deadlocks) so allocation / billing / reversal for the same
 * flat are serialised. Returns the ids that exist in this society.
 */
export async function lockFlats(tx: DbTx, societyId: string, flatIds: string[]): Promise<string[]> {
  const ids = [...new Set(flatIds)].sort();
  if (ids.length === 0) return [];
  const res = await tx.execute(
    sql`SELECT id FROM flats WHERE society_id = ${societyId} AND id IN (${sql.join(
      ids.map((i) => sql`${i}`),
      sql`, `
    )}) ORDER BY id FOR UPDATE`
  );
  return (res.rows as Array<{ id: string }>).map((r) => r.id);
}

export interface FlatLabel {
  id: string;
  flatNumber: string;
  wingName: string | null;
  buildingName: string | null;
  areaSqFt: string | null;
  /** Unit type (1BHK, Shop - Small, ...) and its usage; null when not assigned. */
  unitTypeId: string | null;
  unitTypeName: string | null;
  unitUsage: string | null;
  label: string;
}

export function formatFlatLabel(f: { flatNumber: string; wingName: string | null; buildingName: string | null }) {
  return [f.flatNumber, [f.wingName, f.buildingName].filter(Boolean).join(", ")].filter(Boolean).join(" · ");
}

export async function getFlatLabels(conn: DbOrTx, societyId: string, flatIds?: string[]): Promise<FlatLabel[]> {
  const where = [eq(flats.societyId, societyId)];
  if (flatIds) {
    if (flatIds.length === 0) return [];
    where.push(inArray(flats.id, flatIds));
  }
  const rows = await conn
    .select({
      id: flats.id,
      flatNumber: flats.flatNumber,
      areaSqFt: flats.areaSqFt,
      wingName: wings.name,
      buildingName: buildings.name,
      unitTypeId: flats.unitTypeId,
      unitTypeName: unitTypes.name,
      unitUsage: flats.flatType,
    })
    .from(flats)
    .leftJoin(unitTypes, and(eq(unitTypes.societyId, flats.societyId), eq(unitTypes.id, flats.unitTypeId)))
    .leftJoin(wings, and(eq(wings.societyId, flats.societyId), eq(wings.id, flats.wingId)))
    .leftJoin(buildings, and(eq(buildings.societyId, flats.societyId), eq(buildings.id, flats.buildingId)))
    .where(and(...where));
  return rows
    .map((r) => ({ ...r, label: formatFlatLabel(r) }))
    .sort(
      (a, b) =>
        (a.buildingName ?? "").localeCompare(b.buildingName ?? "") ||
        (a.wingName ?? "").localeCompare(b.wingName ?? "") ||
        a.flatNumber.localeCompare(b.flatNumber, undefined, { numeric: true })
    );
}
