import { and, asc, eq, gt, lt, lte, sql } from "drizzle-orm";
import { db } from "@/db";
import { accountingPeriods, financialYears, societySettings } from "@/db/schema";
import { AccountingError } from "@/lib/accounting/errors";
import { buildFinancialYear } from "@/lib/accounting/dates";
import { logSocietyAction } from "@/lib/audit";
import type { DbOrTx, DbTx } from "./types";

export async function getSocietyFySettings(conn: DbOrTx, societyId: string) {
  const [s] = await conn
    .select({
      month: societySettings.financialYearStartMonth,
      day: societySettings.financialYearStartDay,
    })
    .from(societySettings)
    .where(eq(societySettings.societyId, societyId))
    .limit(1);
  return { month: s?.month ?? 4, day: s?.day ?? 1 };
}

export async function listFinancialYears(societyId: string) {
  const years = await db
    .select()
    .from(financialYears)
    .where(eq(financialYears.societyId, societyId))
    .orderBy(asc(financialYears.startDate));
  const periods = await db
    .select()
    .from(accountingPeriods)
    .where(eq(accountingPeriods.societyId, societyId))
    .orderBy(asc(accountingPeriods.startDate));
  return years.map((fy) => ({
    ...fy,
    periods: periods.filter((p) => p.financialYearId === fy.id),
  }));
}

/**
 * Creates a financial year and its 12 accounting periods atomically.
 * Uses the society's configured start month/day (default 1 April, India).
 * The first FY created for a society automatically becomes current.
 */
export async function createFinancialYear(params: {
  societyId: string;
  startYear: number;
  makeCurrent?: boolean;
  userId: string;
}) {
  const { societyId, startYear, userId } = params;
  if (!Number.isInteger(startYear) || startYear < 1990 || startYear > 2200) {
    throw new AccountingError("startYear is out of range", "INVALID_YEAR", 400);
  }

  const result = await db.transaction(async (tx: DbTx) => {
    // serialise FY creation per society so overlap checks are race-free
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"fy:" + societyId}, 0))`);
    return insertFinancialYear(tx, { societyId, startYear, makeCurrent: params.makeCurrent === true });
  });

  await logSocietyAction({
    societyId,
    actorType: "staff",
    actorId: userId,
    action: "accounting.financial_year.create",
    entityType: "financial_years",
    entityId: result.id,
    metadata: { label: result.label },
  });
  return result;
}

/**
 * Inserts a financial year and its 12 periods inside the caller's transaction. The caller must hold
 * the society's "fy:" advisory lock. The year becomes current when asked to, or when no year is
 * current yet.
 */
export async function insertFinancialYear(
  tx: DbTx,
  params: { societyId: string; startYear: number; makeCurrent: boolean }
) {
  const { societyId, startYear } = params;
  const { month, day } = await getSocietyFySettings(tx, societyId);
  const spec = buildFinancialYear(startYear, month, day);

  const [overlap] = await tx
    .select({ label: financialYears.label })
    .from(financialYears)
    .where(
      and(
        eq(financialYears.societyId, societyId),
        lt(financialYears.startDate, spec.endDate),
        gt(financialYears.endDate, spec.startDate)
      )
    )
    .limit(1);
  if (overlap) {
    throw new AccountingError(`Financial year overlaps existing year ${overlap.label}`, "FY_OVERLAP", 409);
  }

  const [anyCurrent] = await tx
    .select({ id: financialYears.id })
    .from(financialYears)
    .where(and(eq(financialYears.societyId, societyId), eq(financialYears.isCurrent, true)))
    .limit(1);
  const becomeCurrent = params.makeCurrent || !anyCurrent;
  if (becomeCurrent && anyCurrent) {
    await tx
      .update(financialYears)
      .set({ isCurrent: false })
      .where(and(eq(financialYears.societyId, societyId), eq(financialYears.isCurrent, true)));
  }

  const [fy] = await tx
    .insert(financialYears)
    .values({
      societyId,
      label: spec.label,
      startDate: spec.startDate,
      endDate: spec.endDate,
      status: "open",
      isCurrent: becomeCurrent,
    })
    .returning();

  const periods = await tx
    .insert(accountingPeriods)
    .values(
      spec.periods.map((p) => ({
        societyId,
        financialYearId: fy.id,
        periodNumber: p.periodNumber,
        name: p.name,
        startDate: p.startDate,
        endDate: p.endDate,
      }))
    )
    .returning();

  return { ...fy, periods: periods.sort((a, b) => a.periodNumber - b.periodNumber) };
}

export async function setCurrentFinancialYear(params: {
  societyId: string;
  financialYearId: string;
  userId: string;
}) {
  const { societyId, financialYearId, userId } = params;
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"fy:" + societyId}, 0))`);
    const [fy] = await tx
      .select()
      .from(financialYears)
      .where(and(eq(financialYears.societyId, societyId), eq(financialYears.id, financialYearId)))
      .limit(1);
    if (!fy) throw new AccountingError("Financial year not found", "NOT_FOUND", 404);
    if (fy.status === "closed") {
      throw new AccountingError("A closed financial year cannot be made current", "FY_CLOSED", 422);
    }
    await tx
      .update(financialYears)
      .set({ isCurrent: false })
      .where(and(eq(financialYears.societyId, societyId), eq(financialYears.isCurrent, true)));
    await tx
      .update(financialYears)
      .set({ isCurrent: true })
      .where(and(eq(financialYears.societyId, societyId), eq(financialYears.id, financialYearId)));
  });
  await logSocietyAction({
    societyId,
    actorType: "staff",
    actorId: userId,
    action: "accounting.financial_year.set_current",
    entityType: "financial_years",
    entityId: financialYearId,
  });
}

/** Locks or unlocks one accounting period. Locked periods reject all postings (service + DB trigger). */
export async function setPeriodLock(params: {
  societyId: string;
  periodId: string;
  locked: boolean;
  userId: string;
  /** Why a period is being unlocked; kept in the audit log. */
  reason?: string | null;
}) {
  const { societyId, periodId, locked, userId } = params;
  const updated = await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ period: accountingPeriods, fyStatus: financialYears.status })
      .from(accountingPeriods)
      .innerJoin(
        financialYears,
        and(
          eq(financialYears.societyId, accountingPeriods.societyId),
          eq(financialYears.id, accountingPeriods.financialYearId)
        )
      )
      .where(and(eq(accountingPeriods.societyId, societyId), eq(accountingPeriods.id, periodId)))
      .limit(1);
    if (!row) throw new AccountingError("Accounting period not found", "NOT_FOUND", 404);
    if (!locked && row.fyStatus === "closed") {
      throw new AccountingError("Periods of a closed financial year cannot be unlocked", "FY_CLOSED", 422);
    }
    const [p] = await tx
      .update(accountingPeriods)
      .set({
        isLocked: locked,
        lockedAt: locked ? new Date() : null,
        lockedByUserId: locked ? userId : null,
      })
      .where(and(eq(accountingPeriods.societyId, societyId), eq(accountingPeriods.id, periodId)))
      .returning();
    return p;
  });
  await logSocietyAction({
    societyId,
    actorType: "staff",
    actorId: userId,
    action: locked ? "accounting.period.lock" : "accounting.period.unlock",
    entityType: "accounting_periods",
    entityId: periodId,
    metadata: { name: updated.name, ...(params.reason?.trim() ? { reason: params.reason.trim() } : {}) },
  });
  return updated;
}

/**
 * Locks every still-open period of a financial year up to and including `throughPeriodNumber`
 * (month-end close: "lock everything up to September"). Periods already locked are left as they are.
 */
export async function lockPeriodsThrough(params: {
  societyId: string;
  financialYearId: string;
  throughPeriodNumber: number;
  userId: string;
}) {
  const { societyId, financialYearId, throughPeriodNumber, userId } = params;
  if (!Number.isInteger(throughPeriodNumber) || throughPeriodNumber < 1 || throughPeriodNumber > 12) {
    throw new AccountingError("throughPeriodNumber must be between 1 and 12", "INVALID_PERIOD", 400);
  }
  const locked = await db.transaction(async (tx) => {
    const [fy] = await tx
      .select()
      .from(financialYears)
      .where(and(eq(financialYears.societyId, societyId), eq(financialYears.id, financialYearId)))
      .for("update")
      .limit(1);
    if (!fy) throw new AccountingError("Financial year not found", "NOT_FOUND", 404);
    return tx
      .update(accountingPeriods)
      .set({ isLocked: true, lockedAt: new Date(), lockedByUserId: userId })
      .where(
        and(
          eq(accountingPeriods.societyId, societyId),
          eq(accountingPeriods.financialYearId, financialYearId),
          eq(accountingPeriods.isLocked, false),
          lte(accountingPeriods.periodNumber, throughPeriodNumber)
        )
      )
      .returning({ id: accountingPeriods.id, name: accountingPeriods.name });
  });
  if (locked.length) {
    await logSocietyAction({
      societyId,
      actorType: "staff",
      actorId: userId,
      action: "accounting.period.lock_through",
      entityType: "financial_years",
      entityId: financialYearId,
      metadata: { throughPeriodNumber, periods: locked.map((p) => p.name) },
    });
  }
  return { lockedCount: locked.length, periods: locked };
}
