import { and, asc, count, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { flats, maintenanceHeadRates, maintenanceHeads, unitTypes } from "@/db/schema";
import { AccountingError, isUniqueViolation } from "@/lib/accounting/errors";
import { fmt, parseMoney } from "@/lib/accounting/money";
import type { DbOrTx } from "@/lib/services/accounting/types";

/**
 * Unit types (1BHK, 2BHK, Shop - Small, ...) defined by each society, and the per-type rates of
 * maintenance heads charged "per unit type". Everything is scoped to the caller's society.
 */

export type UnitUsage = "residential" | "commercial";

export interface UnitTypeInput {
  code: string;
  name: string;
  usage: UnitUsage;
  displayOrder?: number;
}

export async function listUnitTypes(societyId: string) {
  const [types, counts] = await Promise.all([
    db
      .select()
      .from(unitTypes)
      .where(eq(unitTypes.societyId, societyId))
      .orderBy(asc(unitTypes.displayOrder), asc(unitTypes.name)),
    db
      .select({ unitTypeId: flats.unitTypeId, n: count() })
      .from(flats)
      .where(and(eq(flats.societyId, societyId), sql`${flats.unitTypeId} IS NOT NULL`))
      .groupBy(flats.unitTypeId),
  ]);
  const byType = new Map(counts.map((c) => [c.unitTypeId, Number(c.n)]));
  return types.map((t) => ({
    id: t.id,
    code: t.code,
    name: t.name,
    usage: t.usage as UnitUsage,
    displayOrder: t.displayOrder,
    isActive: t.isActive,
    unitCount: byType.get(t.id) ?? 0,
  }));
}

function cleanInput(input: Partial<UnitTypeInput>) {
  const out: Partial<typeof unitTypes.$inferInsert> = {};
  if (input.code !== undefined) out.code = input.code.trim().toUpperCase();
  if (input.name !== undefined) {
    const name = input.name.trim().replace(/\s+/g, " ");
    if (!name) throw new AccountingError("Enter a name for the unit type", "INVALID_NAME", 400);
    out.name = name;
  }
  if (input.usage !== undefined) out.usage = input.usage;
  if (input.displayOrder !== undefined) out.displayOrder = input.displayOrder;
  return out;
}

function duplicate(e: unknown): never {
  if (isUniqueViolation(e, "unit_types_society_code_uq")) {
    throw new AccountingError("A unit type with this code already exists", "DUPLICATE", 409);
  }
  throw e;
}

export async function createUnitType(societyId: string, input: UnitTypeInput) {
  try {
    const [t] = await db
      .insert(unitTypes)
      .values({ ...cleanInput(input), societyId, code: input.code.trim().toUpperCase(), name: cleanInput({ name: input.name }).name! })
      .returning();
    return t;
  } catch (e) {
    duplicate(e);
  }
}

export async function updateUnitType(
  societyId: string,
  id: string,
  patch: Partial<UnitTypeInput> & { isActive?: boolean }
) {
  const set: Partial<typeof unitTypes.$inferInsert> = { ...cleanInput(patch), updatedAt: new Date() };
  if (patch.isActive !== undefined) set.isActive = patch.isActive;
  try {
    const [t] = await db
      .update(unitTypes)
      .set(set)
      .where(and(eq(unitTypes.societyId, societyId), eq(unitTypes.id, id)))
      .returning();
    if (!t) throw new AccountingError("Unit type not found", "NOT_FOUND", 404);
    return t;
  } catch (e) {
    duplicate(e);
  }
}

/** Deletes a unit type no unit uses (its head rates go with it). Otherwise deactivate it instead. */
export async function deleteUnitType(societyId: string, id: string) {
  const [t] = await db
    .select({ id: unitTypes.id, name: unitTypes.name })
    .from(unitTypes)
    .where(and(eq(unitTypes.societyId, societyId), eq(unitTypes.id, id)))
    .limit(1);
  if (!t) throw new AccountingError("Unit type not found", "NOT_FOUND", 404);
  const [{ n }] = await db
    .select({ n: count() })
    .from(flats)
    .where(and(eq(flats.societyId, societyId), eq(flats.unitTypeId, id)));
  if (Number(n) > 0) {
    throw new AccountingError(
      `${t.name} is set on ${n} unit(s). Change their type first, or mark the type inactive`,
      "IN_USE",
      409
    );
  }
  await db.delete(unitTypes).where(and(eq(unitTypes.societyId, societyId), eq(unitTypes.id, id)));
  return t;
}

/**
 * Sets (or clears, with null) the unit type of several units at once. Bills already issued keep
 * the type and rate they were billed with.
 */
export async function assignUnitType(societyId: string, flatIds: string[], unitTypeId: string | null) {
  const ids = [...new Set(flatIds)];
  if (!ids.length) throw new AccountingError("Choose at least one unit", "NO_FLATS", 400);
  if (unitTypeId) {
    const [t] = await db
      .select({ isActive: unitTypes.isActive })
      .from(unitTypes)
      .where(and(eq(unitTypes.societyId, societyId), eq(unitTypes.id, unitTypeId)))
      .limit(1);
    if (!t) throw new AccountingError("Unit type not found", "NOT_FOUND", 404);
    if (!t.isActive) throw new AccountingError("That unit type is inactive", "INACTIVE", 422);
  }
  return db.transaction(async (tx) => {
    const rows = await tx
      .update(flats)
      .set({ unitTypeId, updatedAt: new Date() })
      .where(and(eq(flats.societyId, societyId), inArray(flats.id, ids)))
      .returning({ id: flats.id });
    if (rows.length !== ids.length) {
      // Rolls back: some ids are not units of this society.
      throw new AccountingError("Some selected units do not exist in this society", "INVALID_FLAT", 422);
    }
    return rows.length;
  });
}

// ------------------------------------------------------------------ head rates per unit type

/** A head's rate for one unit type; rate null = not charged for that type. */
export interface TypeRateInput {
  unitTypeId: string;
  rate: string | number | null;
}

export async function listHeadRates(societyId: string) {
  const rows = await db
    .select({
      headId: maintenanceHeadRates.headId,
      unitTypeId: maintenanceHeadRates.unitTypeId,
      isApplicable: maintenanceHeadRates.isApplicable,
      rate: maintenanceHeadRates.rate,
    })
    .from(maintenanceHeadRates)
    .where(eq(maintenanceHeadRates.societyId, societyId));
  const byHead = new Map<string, Array<{ unitTypeId: string; rate: string | null }>>();
  for (const r of rows) {
    const list = byHead.get(r.headId) ?? [];
    list.push({ unitTypeId: r.unitTypeId, rate: r.isApplicable ? r.rate : null });
    byHead.set(r.headId, list);
  }
  return byHead;
}

/**
 * Replaces a head's per-type rates with the given list (types left out become "rate not set").
 * Must run in the same transaction as the head change.
 */
export async function replaceHeadRates(conn: DbOrTx, societyId: string, headId: string, rates: TypeRateInput[]) {
  const seen = new Set<string>();
  for (const r of rates) {
    if (seen.has(r.unitTypeId)) throw new AccountingError("A unit type is listed twice", "DUPLICATE", 400);
    seen.add(r.unitTypeId);
  }
  if (seen.size) {
    const found = await conn
      .select({ id: unitTypes.id })
      .from(unitTypes)
      .where(and(eq(unitTypes.societyId, societyId), inArray(unitTypes.id, [...seen])));
    if (found.length !== seen.size) throw new AccountingError("Some unit types do not exist in this society", "INVALID_UNIT_TYPE", 422);
  }
  const [h] = await conn
    .select({ id: maintenanceHeads.id })
    .from(maintenanceHeads)
    .where(and(eq(maintenanceHeads.societyId, societyId), eq(maintenanceHeads.id, headId)))
    .limit(1);
  if (!h) throw new AccountingError("Maintenance head not found", "NOT_FOUND", 404);
  await conn
    .delete(maintenanceHeadRates)
    .where(and(eq(maintenanceHeadRates.societyId, societyId), eq(maintenanceHeadRates.headId, headId)));
  if (!rates.length) return;
  await conn.insert(maintenanceHeadRates).values(
    rates.map((r) => {
      if (r.rate === null) return { societyId, headId, unitTypeId: r.unitTypeId, isApplicable: false, rate: null };
      const v = parseMoney(r.rate, "rate");
      if (v.isNegative()) throw new AccountingError("Rate cannot be negative", "INVALID_RATE", 400);
      return { societyId, headId, unitTypeId: r.unitTypeId, isApplicable: true, rate: fmt(v) };
    })
  );
}
