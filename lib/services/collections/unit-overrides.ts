import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { maintenanceHeadRates, maintenanceHeads, maintenanceUnitOverrides } from "@/db/schema";
import { AccountingError } from "@/lib/accounting/errors";
import { fmt, parseMoney } from "@/lib/accounting/money";
import type { DbOrTx } from "@/lib/services/accounting/types";
import { getFlatLabels } from "./common";
import { normalHeadAmount, type HeadAmount, type TypeRateMap } from "./head-amount";

/**
 * Special amounts: one unit pays a different amount on one charge head (a committee decision,
 * e.g. "Flat 304 pays 2,500 maintenance" or "Shop 3 also pays for the terrace"). Billing uses the
 * special amount in place of the head's normal amount; 0 means the head is not charged to that
 * unit. Bills already issued never change. Scoped to the caller's society.
 */

export interface OverrideInput {
  headId: string;
  flatId: string;
  amount: string | number;
  reason: string;
}

/** headId|flatId -> special amount, for billing. */
export async function loadOverrides(conn: DbOrTx, societyId: string): Promise<Map<string, string>> {
  const rows = await conn
    .select({ headId: maintenanceUnitOverrides.headId, flatId: maintenanceUnitOverrides.flatId, amount: maintenanceUnitOverrides.amount })
    .from(maintenanceUnitOverrides)
    .where(eq(maintenanceUnitOverrides.societyId, societyId));
  return new Map(rows.map((r) => [`${r.headId}|${r.flatId}`, r.amount]));
}

async function typeRateMaps(conn: DbOrTx, societyId: string) {
  const rows = await conn
    .select({ headId: maintenanceHeadRates.headId, unitTypeId: maintenanceHeadRates.unitTypeId, isApplicable: maintenanceHeadRates.isApplicable, rate: maintenanceHeadRates.rate })
    .from(maintenanceHeadRates)
    .where(eq(maintenanceHeadRates.societyId, societyId));
  const out = new Map<string, TypeRateMap>();
  for (const r of rows) {
    if (!out.has(r.headId)) out.set(r.headId, new Map());
    out.get(r.headId)!.set(r.unitTypeId, r.isApplicable ? r.rate : null);
  }
  return out;
}

const describeNormal = (n: HeadAmount) => (n.kind === "amount" ? n.amount : n.kind === "not_charged" ? "Not charged" : n.reason);

/** Every special amount of the society, with the unit, the head and what the unit would normally pay. */
export async function listOverrides(societyId: string) {
  const [rows, heads, units, rates] = await Promise.all([
    db.select().from(maintenanceUnitOverrides).where(eq(maintenanceUnitOverrides.societyId, societyId)),
    db.select().from(maintenanceHeads).where(eq(maintenanceHeads.societyId, societyId)),
    getFlatLabels(db, societyId),
    typeRateMaps(db, societyId),
  ]);
  const headById = new Map(heads.map((h) => [h.id, h]));
  const unitById = new Map(units.map((u) => [u.id, u]));
  return rows
    .map((o) => {
      const h = headById.get(o.headId)!;
      const u = unitById.get(o.flatId)!;
      const normal = normalHeadAmount(h, u, rates.get(h.id));
      return {
        id: o.id,
        headId: o.headId,
        headName: h.name,
        headActive: h.isActive,
        flatId: o.flatId,
        flatLabel: u.label,
        unitTypeName: u.unitTypeName,
        amount: o.amount,
        reason: o.reason,
        /** What the unit would pay without the special amount (an amount, "Not charged" or why it cannot be billed). */
        normalAmount: normal.kind === "amount" ? normal.amount : null,
        normalText: describeNormal(normal),
        updatedAt: o.updatedAt,
      };
    })
    .sort((a, b) => a.flatLabel.localeCompare(b.flatLabel, undefined, { numeric: true }) || a.headName.localeCompare(b.headName));
}

function cleanReason(reason: unknown) {
  const r = typeof reason === "string" ? reason.trim().replace(/\s+/g, " ") : "";
  if (r.length < 3 || r.length > 500) {
    throw new AccountingError("Give the reason for the special amount (3–500 characters), e.g. the committee decision", "REASON_REQUIRED", 400);
  }
  return r;
}

/**
 * Sets the special amount of one unit on one head (creates it, or replaces the existing one).
 * Returns the row and whether it was new.
 */
export async function setOverride(societyId: string, input: OverrideInput, userId: string | null) {
  const reason = cleanReason(input.reason);
  const amount = parseMoney(input.amount, "amount");
  if (amount.isNegative()) throw new AccountingError("The special amount cannot be negative", "INVALID_AMOUNT", 400);
  const [head] = await db
    .select({ id: maintenanceHeads.id })
    .from(maintenanceHeads)
    .where(and(eq(maintenanceHeads.societyId, societyId), eq(maintenanceHeads.id, input.headId)))
    .limit(1);
  if (!head) throw new AccountingError("Charge head not found", "INVALID_HEAD", 422);
  const [unit] = await getFlatLabels(db, societyId, [input.flatId]);
  if (!unit) throw new AccountingError("Unit not found in this society", "INVALID_FLAT", 422);

  const [row] = await db
    .insert(maintenanceUnitOverrides)
    .values({ societyId, headId: input.headId, flatId: input.flatId, amount: fmt(amount), reason, createdByUserId: userId })
    .onConflictDoUpdate({
      target: [maintenanceUnitOverrides.headId, maintenanceUnitOverrides.flatId],
      set: { amount: fmt(amount), reason, updatedAt: new Date() },
      setWhere: sql`${maintenanceUnitOverrides.societyId} = ${societyId}`,
    })
    .returning({
      id: maintenanceUnitOverrides.id,
      headId: maintenanceUnitOverrides.headId,
      flatId: maintenanceUnitOverrides.flatId,
      amount: maintenanceUnitOverrides.amount,
      reason: maintenanceUnitOverrides.reason,
      created: sql<boolean>`(xmax = 0)`,
    });
  if (!row) throw new AccountingError("Unit not found in this society", "INVALID_FLAT", 422);
  const { created, ...override } = row;
  return { override, created: Boolean(created), flatLabel: unit.label };
}

/** Removes a special amount: the unit goes back to the head's normal amount from the next bill. */
export async function deleteOverride(societyId: string, id: string) {
  const [row] = await db
    .delete(maintenanceUnitOverrides)
    .where(and(eq(maintenanceUnitOverrides.societyId, societyId), eq(maintenanceUnitOverrides.id, id)))
    .returning();
  if (!row) throw new AccountingError("Special amount not found", "NOT_FOUND", 404);
  return row;
}
