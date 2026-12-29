import Decimal from "decimal.js";
import { and, asc, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import {
  chartOfAccounts,
  maintenanceBillingRuns,
  maintenanceDemandItems,
  maintenanceDemands,
  maintenanceHeads,
  paymentAllocations,
  payments,
  societyFunds,
  societySettings,
} from "@/db/schema";
import { AccountingError, isUniqueViolation } from "@/lib/accounting/errors";
import { isValidIsoDate } from "@/lib/accounting/dates";
import { fmt, money, parseMoney, ZERO } from "@/lib/accounting/money";
import { postJournalEntry, type JournalLineInput } from "@/lib/services/accounting/posting";
import type { DbOrTx } from "@/lib/services/accounting/types";
import {
  docNumber,
  getFlatLabels,
  getOpenFinancialYear,
  getSystemAccounts,
  lockFlats,
  MONTH_NAMES,
  reserveNumbers,
  todayIst,
  type FlatLabel,
} from "./common";
import { applyAdvancesForFlatInTx } from "./payments";
import { grantYearDiscountsInTx } from "./year-discount";
import { listHeadRates, replaceHeadRates, type TypeRateInput } from "./unit-types";
import type { CalculationMethod } from "./head-amount";
import { loadChargeContext, monthlyLines, type LineMethod } from "./flat-charge";
import { loadOverdueBases, type OverdueBase } from "./late-interest";
import { getBillingCycle, lockBillingRuns } from "./billing-frequency";
import { getPenaltyTerms, lastPenaltyDate, listPenalties, planPenalties, postPenaltiesInTx, type PlannedPenalty } from "./late-penalty";
import { termsKey, type PenaltyTerms } from "./penalty-terms";
import { FREQUENCY_LABEL, monthIndex, periodLabel, periodStart, periodStartMonths } from "./period";

// =============================================================================================
// Maintenance heads
// =============================================================================================

export type { CalculationMethod } from "./head-amount";
/** How a bill line was worked out: the head's method, or a special amount set for that unit. */
export type { LineMethod } from "./flat-charge";

/** Heads with, for heads charged per unit type, their rate per type (rate null = not charged). */
export async function listHeads(societyId: string) {
  const [heads, rates] = await Promise.all([listHeadRows(societyId), listHeadRates(societyId)]);
  return heads.map((h) => ({ ...h, typeRates: rates.get(h.id) ?? [] }));
}

function listHeadRows(societyId: string) {
  return db
    .select({
      id: maintenanceHeads.id,
      code: maintenanceHeads.code,
      name: maintenanceHeads.name,
      calculationMethod: maintenanceHeads.calculationMethod,
      defaultRate: maintenanceHeads.defaultRate,
      accountId: maintenanceHeads.incomeAccountId,
      accountCode: chartOfAccounts.code,
      accountName: chartOfAccounts.name,
      fundId: maintenanceHeads.fundId,
      fundName: societyFunds.name,
      displayOrder: maintenanceHeads.displayOrder,
      isActive: maintenanceHeads.isActive,
      payAhead: maintenanceHeads.payAhead,
      yearDiscount: maintenanceHeads.yearDiscount,
    })
    .from(maintenanceHeads)
    .leftJoin(
      chartOfAccounts,
      and(eq(chartOfAccounts.societyId, maintenanceHeads.societyId), eq(chartOfAccounts.id, maintenanceHeads.incomeAccountId))
    )
    .leftJoin(
      societyFunds,
      and(eq(societyFunds.societyId, maintenanceHeads.societyId), eq(societyFunds.id, maintenanceHeads.fundId))
    )
    .where(eq(maintenanceHeads.societyId, societyId))
    .orderBy(asc(maintenanceHeads.displayOrder), asc(maintenanceHeads.code));
}

/** Where a head credits: an income account, or a fund (its control account + fund dimension). */
async function resolveHeadTarget(
  conn: DbOrTx,
  societyId: string,
  accountId: string | null | undefined,
  fundId: string | null | undefined
): Promise<{ accountId: string; fundId: string | null }> {
  let fund: typeof societyFunds.$inferSelect | undefined;
  if (fundId) {
    [fund] = await conn
      .select()
      .from(societyFunds)
      .where(and(eq(societyFunds.societyId, societyId), eq(societyFunds.id, fundId)))
      .limit(1);
    if (!fund || !fund.isActive) throw new AccountingError("Fund not found or inactive", "INVALID_FUND", 422);
    if (!accountId) {
      if (!fund.controlAccountId) {
        throw new AccountingError("That fund has no ledger account linked to it", "INVALID_FUND", 422);
      }
      accountId = fund.controlAccountId;
    }
  }
  if (!accountId) {
    const acc = await getSystemAccounts(conn, societyId);
    accountId = acc.maintenance_income;
  }
  const [a] = await conn
    .select()
    .from(chartOfAccounts)
    .where(and(eq(chartOfAccounts.societyId, societyId), eq(chartOfAccounts.id, accountId)))
    .limit(1);
  if (!a) throw new AccountingError("Account not found", "ACCOUNT_NOT_FOUND", 422);
  if (a.isGroup || !a.isActive) throw new AccountingError("Pick an active ledger (not a group) account", "INVALID_ACCOUNT", 422);
  if (a.accountType !== "income" && a.accountType !== "liability") {
    throw new AccountingError("A maintenance head must credit an income account or a fund account", "INVALID_ACCOUNT", 422);
  }
  if (a.requiresFlat || a.requiresVendor) {
    throw new AccountingError("That account cannot be used for a maintenance head", "INVALID_ACCOUNT", 422);
  }
  if (a.requiresFund && !fund) {
    throw new AccountingError(`${a.name} tracks funds: choose which fund this head contributes to`, "FUND_REQUIRED", 422);
  }
  if (!a.requiresFund && fund) {
    throw new AccountingError(`${a.name} does not track funds; pick the fund's own account`, "INVALID_ACCOUNT", 422);
  }
  return { accountId: a.id, fundId: fund?.id ?? null };
}

export interface HeadInput {
  code: string;
  name: string;
  calculationMethod: CalculationMethod;
  defaultRate: string | number;
  accountId?: string | null;
  fundId?: string | null;
  displayOrder?: number;
  /** Part of the amount members pay ahead (default yes). */
  payAhead?: boolean;
  /** The full-year discount is worked out on this head too (default yes). */
  yearDiscount?: boolean;
  /** Per-unit-type rates (replaces the head's whole list when given). */
  typeRates?: TypeRateInput[];
}

function parseRate(v: string | number): string {
  const r = parseMoney(v, "rate");
  if (r.isNegative()) throw new AccountingError("Rate cannot be negative", "INVALID_RATE", 400);
  return fmt(r);
}

export async function createHead(societyId: string, input: HeadInput) {
  const target = await resolveHeadTarget(db, societyId, input.accountId, input.fundId);
  try {
    return await db.transaction(async (tx) => {
      const [h] = await tx
        .insert(maintenanceHeads)
        .values({
          societyId,
          code: input.code.trim().toUpperCase(),
          name: input.name.trim(),
          calculationMethod: input.calculationMethod,
          defaultRate: parseRate(input.defaultRate),
          incomeAccountId: target.accountId,
          fundId: target.fundId,
          displayOrder: input.displayOrder ?? 0,
          payAhead: input.payAhead ?? true,
          yearDiscount: input.yearDiscount ?? true,
        })
        .returning();
      if (input.typeRates) await replaceHeadRates(tx, societyId, h.id, input.typeRates);
      return h;
    });
  } catch (e) {
    if (isUniqueViolation(e, "maintenance_heads_society_code_uq")) {
      throw new AccountingError("A head with this code already exists", "DUPLICATE", 409);
    }
    throw e;
  }
}

export async function updateHead(
  societyId: string,
  headId: string,
  patch: Partial<HeadInput> & { isActive?: boolean }
) {
  const [h] = await db
    .select()
    .from(maintenanceHeads)
    .where(and(eq(maintenanceHeads.societyId, societyId), eq(maintenanceHeads.id, headId)))
    .limit(1);
  if (!h) throw new AccountingError("Maintenance head not found", "NOT_FOUND", 404);
  const set: Partial<typeof maintenanceHeads.$inferInsert> = { updatedAt: new Date() };
  if (patch.name !== undefined) set.name = patch.name.trim();
  if (patch.code !== undefined) set.code = patch.code.trim().toUpperCase();
  if (patch.calculationMethod !== undefined) set.calculationMethod = patch.calculationMethod;
  if (patch.defaultRate !== undefined) set.defaultRate = parseRate(patch.defaultRate);
  if (patch.displayOrder !== undefined) set.displayOrder = patch.displayOrder;
  if (patch.isActive !== undefined) set.isActive = patch.isActive;
  if (patch.payAhead !== undefined) set.payAhead = patch.payAhead;
  if (patch.yearDiscount !== undefined) set.yearDiscount = patch.yearDiscount;
  if (patch.accountId !== undefined || patch.fundId !== undefined) {
    const t = await resolveHeadTarget(
      db,
      societyId,
      patch.accountId !== undefined ? patch.accountId : patch.fundId !== undefined ? null : h.incomeAccountId,
      patch.fundId !== undefined ? patch.fundId : h.fundId
    );
    set.incomeAccountId = t.accountId;
    set.fundId = t.fundId;
  }
  try {
    return await db.transaction(async (tx) => {
      const [u] = await tx
        .update(maintenanceHeads)
        .set(set)
        .where(and(eq(maintenanceHeads.societyId, societyId), eq(maintenanceHeads.id, headId)))
        .returning();
      if (patch.typeRates) await replaceHeadRates(tx, societyId, headId, patch.typeRates);
      return u;
    });
  } catch (e) {
    if (isUniqueViolation(e, "maintenance_heads_society_code_uq")) {
      throw new AccountingError("A head with this code already exists", "DUPLICATE", 409);
    }
    throw e;
  }
}

// =============================================================================================
// Bill generation
// =============================================================================================

export interface GenerateInput {
  societyId: string;
  userId: string;
  billingYear: number;
  /** First month of the period; with longer frequencies it must be a month a period starts in. */
  billingMonth: number;
  /**
   * The period length the user was shown. Optional: when given and the society's frequency has
   * changed since, the run is refused instead of billing a different amount.
   */
  periodMonths?: number;
  billDate: string;
  dueDate: string;
  flatIds?: string[];
  headIds?: string[];
  chargeInterest?: boolean;
  /** Overrides the society's configured annual rate for this run. */
  interestRateAnnual?: string | number;
  /** Adds the society's late penalty to earlier unpaid bills of the flats billed (it replaces interest). */
  chargePenalty?: boolean;
  /** The terms the user was shown (termsKey); refused if they have changed since. */
  penaltyKey?: string;
  applyAdvances?: boolean;
  notes?: string | null;
  idempotencyKey: string;
  /**
   * regular (default): the period's bill; no month of a flat is billed twice.
   * supplementary: an extra bill for a month that may already be billed (one-off charges). It needs
   * the heads chosen explicitly and a reason, and never carries interest.
   */
  billType?: BillType;
  /** Required for supplementary bills (3–500 characters); shown on the bill. */
  reason?: string | null;
}

export type BillType = "regular" | "supplementary";

export interface PlannedBill {
  flatId: string;
  flatLabel: string;
  /** Unit type at planning time (null when not set). */
  unitTypeName: string | null;
  /** Residential or commercial at planning time (kept on the bill, for reports). */
  unitUsage: "residential" | "commercial";
  items: Array<{
    headId: string;
    name: string;
    /** For the whole period. */
    amount: string;
    /** For one month (amount = monthly x months in the period). */
    monthlyAmount: string;
    accountId: string;
    fundId: string | null;
    /** How the line was worked out (kept on the bill line). */
    method: LineMethod;
    rate: string;
    quantity: string | null;
    unitTypeName: string | null;
  }>;
  principal: string;
  overduePrincipal: string;
  interest: string;
  /** Months of interest charged on this bill (monthly billing: at most 1). */
  interestMonths: number;
  total: string;
  /** Late penalties this run adds to the flat's earlier bills (not part of `total`). */
  penalties: PlannedPenalty[];
  /** The flat has a payment waiting for approval: approve it first, or it may be charged for being late. */
  paymentPending: boolean;
  /** Live bills this flat already has in the period (numbers), e.g. its regular bill. */
  existingBills: string[];
}

export interface BillingPlan {
  billType: BillType;
  reason: string | null;
  billingYear: number;
  billingMonth: number;
  periodMonths: number;
  periodLabel: string;
  billDate: string;
  dueDate: string;
  interestRateAnnual: string;
  /** Late penalty terms used, or null when none is charged. */
  penalty: PenaltyTerms | null;
  penaltyKey: string;
  bills: PlannedBill[];
  skipped: Array<{ flatId: string; flatLabel: string; reason: string }>;
  /** `total` is the new bills; `penalty` is added to earlier bills. */
  totals: { flats: number; principal: string; interest: string; total: string; penalty: string };
}

const CHUNK = 150; // flats per journal entry (journal entries are capped at 500 lines)

function validateGenerateDates(i: Pick<GenerateInput, "billingYear" | "billingMonth" | "billDate" | "dueDate">) {
  if (!Number.isInteger(i.billingMonth) || i.billingMonth < 1 || i.billingMonth > 12) {
    throw new AccountingError("billingMonth must be 1–12", "INVALID_MONTH", 400);
  }
  if (!Number.isInteger(i.billingYear) || i.billingYear < 2000 || i.billingYear > 2100) {
    throw new AccountingError("billingYear is invalid", "INVALID_YEAR", 400);
  }
  if (!isValidIsoDate(i.billDate) || !isValidIsoDate(i.dueDate)) {
    throw new AccountingError("billDate and dueDate must be YYYY-MM-DD", "INVALID_DATE", 400);
  }
  if (i.dueDate < i.billDate) throw new AccountingError("Due date cannot be before the bill date", "INVALID_DATE", 400);
}

/** Checks the extra-bill rules; returns the bill type and the trimmed reason. */
function validateBillType(input: Pick<GenerateInput, "billType" | "reason" | "headIds" | "chargeInterest" | "chargePenalty">) {
  const billType: BillType = input.billType ?? "regular";
  if (billType !== "regular" && billType !== "supplementary") {
    throw new AccountingError("billType must be regular or supplementary", "INVALID_BILL_TYPE", 400);
  }
  if (billType === "regular") return { billType, reason: null };
  const reason = input.reason?.trim() ?? "";
  if (reason.length < 3 || reason.length > 500) {
    throw new AccountingError("An extra bill needs a reason (3–500 characters); it is shown on the bill", "REASON_REQUIRED", 400);
  }
  if (!input.headIds?.length) {
    throw new AccountingError("Choose the charge heads for the extra bill", "HEADS_REQUIRED", 400);
  }
  if (input.chargeInterest) {
    throw new AccountingError("Interest is charged on regular monthly bills only, not on extra bills", "NO_INTEREST_ON_EXTRA", 400);
  }
  if (input.chargePenalty) {
    throw new AccountingError("The late penalty is added with regular bills only, not with extra bills", "NO_PENALTY_ON_EXTRA", 400);
  }
  return { billType, reason };
}

/** Months the run's bills cover, after checking the period start. Extra bills are for one month. */
async function resolvePeriod(conn: DbOrTx, input: Pick<GenerateInput, "societyId" | "billingMonth" | "billingYear" | "periodMonths">, billType: BillType) {
  if (billType === "supplementary") return 1;
  const { frequency, fyStartMonth } = await getBillingCycle(conn, input.societyId);
  if (input.periodMonths !== undefined && input.periodMonths !== frequency) {
    throw new AccountingError(
      `This society now bills ${FREQUENCY_LABEL[frequency].toLowerCase()}. Reload the page and preview the bills again`,
      "FREQUENCY_CHANGED",
      409
    );
  }
  const start = monthIndex(input.billingYear, input.billingMonth);
  if (periodStart(start, frequency, fyStartMonth) !== start) {
    const starts = periodStartMonths(frequency, fyStartMonth).map((m) => MONTH_NAMES[m - 1]);
    throw new AccountingError(
      `This society bills ${FREQUENCY_LABEL[frequency].toLowerCase()}: a period starts in ${starts.join(", ")}`,
      "INVALID_PERIOD",
      422
    );
  }
  return frequency;
}

/** Bills that cover any of the `months` months from month index `from`. */
function coversMonths(from: number, months: number): SQL {
  const start = sql`(${maintenanceDemands.billingYear} * 12 + ${maintenanceDemands.billingMonth} - 1)`;
  return sql`${start} < ${from + months} AND ${start} + ${maintenanceDemands.periodMonths} > ${from}`;
}

function alreadyBilledReason(b: { number: string; year: number; month: number; months: number }, input: { billingYear: number; billingMonth: number }, periodMonths: number) {
  if (b.year === input.billingYear && b.month === input.billingMonth && b.months === periodMonths) {
    return `Already billed for this ${periodMonths === 1 ? "month" : "period"} (${b.number})`;
  }
  return `Already billed for ${periodMonths === 1 ? "this month" : "part of this period"} (${b.number}, ${periodLabel(b.year, b.month, b.months)})`;
}

/** Pure computation of what a run would bill. Used for the preview and (inside the lock) for posting. */
export async function planBilling(conn: DbOrTx, input: Omit<GenerateInput, "idempotencyKey" | "userId">): Promise<BillingPlan> {
  validateGenerateDates(input);
  const { billType, reason } = validateBillType(input);
  const { societyId } = input;
  const periodMonths = await resolvePeriod(conn, input, billType);
  const label = periodLabel(input.billingYear, input.billingMonth, periodMonths);

  const headWhere: SQL[] = [eq(maintenanceHeads.societyId, societyId), eq(maintenanceHeads.isActive, true)];
  if (input.headIds?.length) headWhere.push(inArray(maintenanceHeads.id, input.headIds));
  const heads = await conn
    .select()
    .from(maintenanceHeads)
    .where(and(...headWhere))
    .orderBy(asc(maintenanceHeads.displayOrder), asc(maintenanceHeads.code));
  if (!heads.length) {
    throw new AccountingError("No active maintenance heads. Add at least one head first", "NO_HEADS", 422);
  }
  if (input.headIds?.length && heads.length !== new Set(input.headIds).size) {
    throw new AccountingError("Some selected heads are missing or inactive", "INVALID_HEAD", 422);
  }
  const charges = await loadChargeContext(conn, societyId, heads);

  const flats: FlatLabel[] = await getFlatLabels(conn, societyId, input.flatIds?.length ? input.flatIds : undefined);
  if (input.flatIds?.length && flats.length !== new Set(input.flatIds).size) {
    throw new AccountingError("Some selected flats do not exist in this society", "INVALID_FLAT", 422);
  }
  if (!flats.length) throw new AccountingError("This society has no flats to bill", "NO_FLATS", 422);

  const already = await conn
    .select({
      flatId: maintenanceDemands.flatId,
      number: maintenanceDemands.demandNumber,
      type: maintenanceDemands.demandType,
      year: maintenanceDemands.billingYear,
      month: maintenanceDemands.billingMonth,
      months: maintenanceDemands.periodMonths,
    })
    .from(maintenanceDemands)
    .where(
      and(
        eq(maintenanceDemands.societyId, societyId),
        coversMonths(monthIndex(input.billingYear, input.billingMonth), periodMonths),
        sql`${maintenanceDemands.status} <> 'cancelled'`
      )
    );
  // A regular bill is skipped when a regular bill already covers any month of the period; extra bills
  // never block it. An extra bill is allowed either way (the preview lists the existing bills).
  const regularBilled = new Map(already.filter((a) => a.type === "regular").map((a) => [a.flatId, a]));
  const existingByFlat = new Map<string, string[]>();
  for (const a of already) existingByFlat.set(a.flatId, [...(existingByFlat.get(a.flatId) ?? []), a.number]);

  const terms = input.chargeInterest || input.chargePenalty ? await getPenaltyTerms(conn, societyId) : null;
  const penaltyOn = !!terms && terms.type !== "none";
  if (input.chargeInterest && penaltyOn) {
    throw new AccountingError(
      "This society charges a late penalty, which replaces late interest. Reload the page and preview the bills again",
      "PENALTY_REPLACES_INTEREST",
      409
    );
  }
  const penalty = input.chargePenalty && penaltyOn ? terms : null;
  if (input.chargePenalty && (!penalty || (input.penaltyKey !== undefined && input.penaltyKey !== termsKey(penalty)))) {
    throw new AccountingError("The late penalty settings have changed. Reload the page and preview the bills again", "PENALTY_CHANGED", 409);
  }

  let rate = ZERO;
  if (input.chargeInterest) {
    if (input.interestRateAnnual !== undefined && input.interestRateAnnual !== null && input.interestRateAnnual !== "") {
      rate = parseMoney(input.interestRateAnnual, "interestRateAnnual");
    } else {
      const [s] = await conn
        .select({ r: societySettings.overdueInterestRateAnnual })
        .from(societySettings)
        .where(eq(societySettings.societyId, societyId))
        .limit(1);
      rate = money(s?.r ?? "0");
    }
    if (rate.isNegative() || rate.gt(100)) throw new AccountingError("Interest rate must be 0–100% p.a.", "INVALID_RATE", 400);
  }

  const overdueByFlat = rate.gt(0) || penalty
    ? await loadOverdueBases(conn, societyId, input.billDate, periodMonths)
    : new Map<string, OverdueBase>();
  const penaltyByFlat = penalty
    ? await planPenalties(conn, societyId, { month: monthIndex(input.billingYear, input.billingMonth), billDate: input.billDate }, penalty)
    : new Map<string, PlannedPenalty[]>();
  const pending = new Set(
    penalty
      ? (
          await conn
            .select({ flatId: payments.flatId })
            .from(payments)
            .where(and(eq(payments.societyId, societyId), eq(payments.status, "pending_verification")))
        ).map((p) => p.flatId)
      : []
  );

  const bills: PlannedBill[] = [];
  const skipped: BillingPlan["skipped"] = [];
  let tp = ZERO;
  let ti = ZERO;
  let tl = ZERO;
  for (const f of flats) {
    const existing = billType === "regular" ? regularBilled.get(f.id) : undefined;
    if (existing) {
      skipped.push({ flatId: f.id, flatLabel: f.label, reason: alreadyBilledReason(existing, input, periodMonths) });
      continue;
    }
    const { lines, problem } = monthlyLines(charges, f);
    if (problem) {
      skipped.push({ flatId: f.id, flatLabel: f.label, reason: problem });
      continue;
    }
    const items: PlannedBill["items"] = lines.map((l) => ({
      headId: l.head.id,
      name: l.head.name,
      // Rounded per month first, so a quarter is exactly three monthly bills.
      amount: fmt(money(l.amount).times(periodMonths)),
      monthlyAmount: l.amount,
      accountId: l.head.incomeAccountId,
      fundId: l.head.fundId,
      method: l.method,
      rate: l.rate,
      quantity: l.quantity,
      unitTypeName: l.unitTypeName,
    }));
    const principal = items.reduce((s, it) => s.plus(money(it.amount)), ZERO);
    if (principal.lte(0)) {
      skipped.push({ flatId: f.id, flatLabel: f.label, reason: "Nothing to bill (all heads are zero)" });
      continue;
    }
    const base = overdueByFlat.get(f.id);
    const overdue = base?.overdue ?? ZERO;
    // Simple monthly interest on overdue principal only (no interest on interest).
    const interest = base?.principalMonths.gt(0)
      ? base.principalMonths.times(rate).dividedBy(1200).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      : ZERO;
    const penalties = penaltyByFlat.get(f.id) ?? [];
    tl = penalties.reduce((s, p) => s.plus(money(p.amount)), tl);
    tp = tp.plus(principal);
    ti = ti.plus(interest);
    bills.push({
      flatId: f.id,
      flatLabel: f.label,
      unitTypeName: f.unitTypeName,
      unitUsage: f.unitUsage === "commercial" ? "commercial" : "residential",
      items,
      principal: fmt(principal),
      overduePrincipal: fmt(overdue.gt(0) ? overdue : ZERO),
      interest: fmt(interest),
      interestMonths: rate.gt(0) ? (base?.months ?? 0) : 0,
      total: fmt(principal.plus(interest)),
      penalties,
      paymentPending: pending.has(f.id),
      existingBills: (existingByFlat.get(f.id) ?? []).sort(),
    });
  }
  return {
    billType,
    reason,
    billingYear: input.billingYear,
    billingMonth: input.billingMonth,
    periodMonths,
    periodLabel: label,
    billDate: input.billDate,
    dueDate: input.dueDate,
    interestRateAnnual: fmt(rate),
    penalty,
    penaltyKey: termsKey(penalty),
    bills,
    skipped,
    totals: { flats: bills.length, principal: fmt(tp), interest: fmt(ti), total: fmt(tp.plus(ti)), penalty: fmt(tl) },
  };
}

export async function generateBills(input: GenerateInput) {
  const key = input.idempotencyKey?.trim();
  if (!key || key.length > 128) throw new AccountingError("idempotencyKey is required", "MISSING_IDEMPOTENCY", 400);
  validateGenerateDates(input);
  const { billType, reason } = validateBillType(input);
  const { societyId } = input;

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${societyId + ":billing:" + key}, 0))`);
    const [prior] = await tx
      .select()
      .from(maintenanceBillingRuns)
      .where(and(eq(maintenanceBillingRuns.societyId, societyId), eq(maintenanceBillingRuns.idempotencyKey, key)))
      .limit(1);
    if (prior) {
      if (prior.billingYear !== input.billingYear || prior.billingMonth !== input.billingMonth || prior.runType !== billType) {
        throw new AccountingError("idempotencyKey was already used for a different billing run", "IDEMPOTENCY_CONFLICT", 409);
      }
      return { run: prior, replay: true, skipped: [], advancesApplied: "0.00", yearDiscounts: { flats: 0, total: "0.00" } };
    }
    // Serialise runs for the same society (two admins clicking "Generate" at once).
    await lockBillingRuns(tx, societyId);

    const candidateIds = (await getFlatLabels(tx, societyId, input.flatIds?.length ? input.flatIds : undefined)).map((f) => f.id);
    await lockFlats(tx, societyId, candidateIds);
    const plan = await planBilling(tx, input);
    if (!plan.bills.length) {
      throw new AccountingError(
        plan.skipped.length
          ? `Nothing to bill: ${plan.skipped[0].reason}${plan.skipped.length > 1 ? ` (+${plan.skipped.length - 1} more)` : ""}`
          : "Nothing to bill",
        "NOTHING_TO_BILL",
        422
      );
    }
    const fy = await getOpenFinancialYear(tx, societyId, input.billDate);
    const acc = await getSystemAccounts(tx, societyId);

    const [run] = await tx
      .insert(maintenanceBillingRuns)
      .values({
        societyId,
        financialYearId: fy.id,
        billingYear: input.billingYear,
        billingMonth: input.billingMonth,
        periodMonths: plan.periodMonths,
        billDate: input.billDate,
        dueDate: input.dueDate,
        interestRateAnnual: plan.interestRateAnnual,
        demandCount: plan.bills.length,
        totalAmount: plan.totals.total,
        latePenaltyAmount: plan.totals.penalty,
        idempotencyKey: key,
        runType: billType,
        notes: (billType === "supplementary" ? reason : input.notes?.trim().slice(0, 1000)) || null,
        createdByUserId: input.userId,
      })
      .returning();

    const first = await reserveNumbers(tx, societyId, fy.id, "BILL", plan.bills.length);
    const numbered = plan.bills.map((b, i) => ({ ...b, demandNumber: docNumber("MB", fy.label, first + i) }));
    const chunks: (typeof numbered)[] = [];
    for (let i = 0; i < numbered.length; i += CHUNK) chunks.push(numbered.slice(i, i + CHUNK));

    for (let k = 0; k < chunks.length; k++) {
      const chunk = chunks[k];
      const lines: JournalLineInput[] = [];
      const credits = new Map<string, { accountId: string; fundId: string | null; amount: Decimal }>();
      let interestTotal = ZERO;
      for (const b of chunk) {
        const narration = `${b.demandNumber} · Flat ${b.flatLabel}${billType === "supplementary" ? " · extra bill" : ""}`;
        lines.push({ accountId: acc.maintenance_receivable, debit: b.principal, flatId: b.flatId, narration });
        if (money(b.interest).gt(0)) {
          lines.push({ accountId: acc.interest_receivable, debit: b.interest, flatId: b.flatId, narration: `${narration} · interest` });
          interestTotal = interestTotal.plus(money(b.interest));
        }
        for (const it of b.items) {
          const ck = `${it.accountId}|${it.fundId ?? ""}`;
          const cur = credits.get(ck) ?? { accountId: it.accountId, fundId: it.fundId, amount: ZERO };
          cur.amount = cur.amount.plus(money(it.amount));
          credits.set(ck, cur);
        }
      }
      for (const c of credits.values()) {
        lines.push({
          accountId: c.accountId,
          credit: fmt(c.amount),
          fundId: c.fundId,
          narration: billType === "supplementary" ? `Extra bill ${plan.periodLabel}: ${reason}`.slice(0, 500) : `Maintenance ${plan.periodLabel}`,
        });
      }
      if (interestTotal.gt(0)) {
        lines.push({ accountId: acc.interest_income, credit: fmt(interestTotal), narration: `Interest on overdue dues ${plan.periodLabel}` });
      }
      const { entry } = await postJournalEntry(
        {
          societyId,
          entryDate: input.billDate,
          description:
            (billType === "supplementary" ? `Extra bills for ${plan.periodLabel}: ${reason}`.slice(0, 400) : `Maintenance bills for ${plan.periodLabel}`) +
            (chunks.length > 1 ? ` (part ${k + 1} of ${chunks.length})` : ""),
          sourceType: "maintenance_demand",
          sourceId: run.id,
          idempotencyKey: `billing:${run.id}:${k + 1}`,
          voucherSeries: "MD",
          createdByUserId: input.userId,
          lines,
        },
        tx
      );
      const inserted = await tx
        .insert(maintenanceDemands)
        .values(
          chunk.map((b) => ({
            societyId,
            flatId: b.flatId,
            financialYearId: fy.id,
            demandNumber: b.demandNumber,
            billingMonth: input.billingMonth,
            billingYear: input.billingYear,
            periodMonths: plan.periodMonths,
            billDate: input.billDate,
            dueDate: input.dueDate,
            principalAmount: b.principal,
            interestAmount: b.interest,
            totalAmount: b.total,
            status: "posted",
            demandType: billType,
            extraReason: reason,
            unitUsage: b.unitUsage,
            billingRunId: run.id,
            journalEntryId: entry.id,
            createdByUserId: input.userId,
          }))
        )
        .returning({ id: maintenanceDemands.id, flatId: maintenanceDemands.flatId });
      const idByFlat = new Map(inserted.map((d) => [d.flatId, d.id]));
      const itemRows = chunk.flatMap((b) =>
        b.items.map((it) => ({
          societyId,
          demandId: idByFlat.get(b.flatId)!,
          headId: it.headId,
          description: it.name,
          amount: it.amount,
          accountId: it.accountId,
          fundId: it.fundId,
          calculationMethod: it.method,
          rate: it.rate,
          quantity: it.quantity,
          unitTypeName: it.unitTypeName,
        }))
      );
      if (itemRows.length) await tx.insert(maintenanceDemandItems).values(itemRows);
    }

    if (plan.penalty) {
      await postPenaltiesInTx(tx, {
        societyId,
        userId: input.userId,
        runId: run.id,
        billDate: input.billDate,
        label: plan.periodLabel,
        terms: plan.penalty,
        acc,
        flats: plan.bills.filter((b) => b.penalties.length),
      });
    }

    // Members who paid the year before it began get their full-year discount with its first bill.
    let yearDiscounts = { flats: 0, total: "0.00" };
    if (billType === "regular") {
      const given = await grantYearDiscountsInTx(tx, {
        societyId,
        flatIds: plan.bills.map((b) => b.flatId),
        date: input.billDate,
        userId: input.userId,
        acc,
      });
      yearDiscounts = { flats: given.size, total: fmt([...given.values()].reduce((s, v) => s.plus(money(v)), ZERO)) };
    }

    // Use any credit balance (advance) the flats already hold against the new bills.
    let advancesApplied = ZERO;
    if (input.applyAdvances !== false) {
      const billedFlatIds = plan.bills.map((b) => b.flatId);
      const res = await tx.execute(sql`
        SELECT flat_id FROM journal_lines
        WHERE society_id = ${societyId} AND account_id = ${acc.member_advances}
          AND flat_id IN (${sql.join(billedFlatIds.map((f) => sql`${f}`), sql`, `)})
          AND EXISTS (SELECT 1 FROM journal_entries je WHERE je.society_id = journal_lines.society_id AND je.id = journal_lines.journal_entry_id AND je.status IN ('posted','reversed'))
        GROUP BY flat_id HAVING SUM(credit) - SUM(debit) > 0`);
      for (const r of res.rows as Array<{ flat_id: string }>) {
        const a = await applyAdvancesForFlatInTx(tx, {
          societyId,
          flatId: r.flat_id,
          date: input.billDate,
          userId: input.userId,
          acc,
        });
        advancesApplied = advancesApplied.plus(money(a.applied));
      }
    }

    return { run, replay: false, skipped: plan.skipped, advancesApplied: fmt(advancesApplied), yearDiscounts };
  });
}

// =============================================================================================
// Queries
// =============================================================================================

export async function listRuns(societyId: string) {
  return db
    .select()
    .from(maintenanceBillingRuns)
    .where(eq(maintenanceBillingRuns.societyId, societyId))
    .orderBy(desc(maintenanceBillingRuns.createdAt))
    .limit(100);
}

export type DemandPayState = "unpaid" | "partially_paid" | "paid" | "cancelled";

interface DemandRow {
  id: string;
  flat_id: string;
  demand_number: string;
  billing_month: number;
  billing_year: number;
  period_months: number;
  bill_date: string;
  due_date: string;
  principal_amount: string;
  interest_amount: string;
  penalty_amount: string;
  total_amount: string;
  status: string;
  billing_run_id: string | null;
  journal_entry_id: string | null;
  cancel_reason: string | null;
  demand_type: BillType;
  extra_reason: string | null;
  paid: string;
}

function decorate(r: DemandRow, labels: Map<string, string>, today: string) {
  const paid = money(r.paid);
  const total = money(r.total_amount);
  const balance = r.status === "cancelled" ? ZERO : total.minus(paid);
  const payState: DemandPayState =
    r.status === "cancelled" ? "cancelled" : balance.lte(0) ? "paid" : paid.gt(0) ? "partially_paid" : "unpaid";
  return {
    id: r.id,
    flatId: r.flat_id,
    flatLabel: labels.get(r.flat_id) ?? "",
    demandNumber: r.demand_number,
    billingMonth: r.billing_month,
    billingYear: r.billing_year,
    periodMonths: r.period_months,
    periodLabel: periodLabel(r.billing_year, r.billing_month, r.period_months),
    billDate: r.bill_date,
    dueDate: r.due_date,
    principalAmount: r.principal_amount,
    /** Interest charged on the bill itself; late penalties added since are separate. */
    interestAmount: fmt(money(r.interest_amount).minus(money(r.penalty_amount))),
    penaltyAmount: r.penalty_amount,
    totalAmount: r.total_amount,
    paidAmount: fmt(paid),
    balance: fmt(balance),
    status: r.status,
    payState,
    overdue: payState !== "paid" && payState !== "cancelled" && r.due_date < today,
    billingRunId: r.billing_run_id,
    journalEntryId: r.journal_entry_id,
    cancelReason: r.cancel_reason,
    billType: r.demand_type,
    extraReason: r.extra_reason,
  };
}

/** Bills covering the chosen month and/or year (a quarterly bill is found under each of its months). */
function periodFilter(year?: number, month?: number): SQL {
  if (!year && !month) return sql``;
  const start = sql`(d.billing_year * 12 + d.billing_month - 1)`;
  if (year) {
    const from = monthIndex(year, month ?? 1);
    return sql`AND ${start} < ${from + (month ? 1 : 12)} AND ${start} + d.period_months > ${from}`;
  }
  return sql`AND ((${month! - 1} - (d.billing_month - 1) + 12) % 12) < d.period_months`;
}

export type DemandView = ReturnType<typeof decorate>;

export async function listDemands(params: {
  societyId: string;
  flatId?: string;
  billingYear?: number;
  billingMonth?: number;
  runId?: string;
  payState?: DemandPayState | "outstanding";
  limit?: number;
}): Promise<DemandView[]> {
  const { societyId } = params;
  const res = await db.execute(sql`
    SELECT d.id, d.flat_id, d.demand_number, d.billing_month, d.billing_year, d.period_months,
           d.bill_date::text AS bill_date, d.due_date::text AS due_date,
           d.principal_amount::text AS principal_amount, d.interest_amount::text AS interest_amount, d.penalty_amount::text AS penalty_amount,
           d.total_amount::text AS total_amount, d.status, d.billing_run_id, d.journal_entry_id, d.cancel_reason,
           d.demand_type, d.extra_reason,
           COALESCE(SUM(a.allocated_amount) FILTER (WHERE a.reversed_at IS NULL), 0)::text AS paid
    FROM maintenance_demands d
    LEFT JOIN payment_allocations a ON a.society_id = d.society_id AND a.demand_id = d.id
    WHERE d.society_id = ${societyId}
      ${params.flatId ? sql`AND d.flat_id = ${params.flatId}` : sql``}
      ${periodFilter(params.billingYear, params.billingMonth)}
      ${params.runId ? sql`AND d.billing_run_id = ${params.runId}` : sql``}
    GROUP BY d.id
    ORDER BY d.bill_date DESC, d.demand_number DESC
    LIMIT ${Math.min(params.limit ?? 1000, 5000)}`);
  const rows = res.rows as unknown as DemandRow[];
  const labels = new Map(
    (await getFlatLabels(db, societyId, [...new Set(rows.map((r) => r.flat_id))])).map((f) => [f.id, f.label])
  );
  const today = todayIst();
  let out = rows.map((r) => decorate(r, labels, today));
  if (params.payState === "outstanding") out = out.filter((d) => d.payState === "unpaid" || d.payState === "partially_paid");
  else if (params.payState) out = out.filter((d) => d.payState === params.payState);
  return out;
}

export async function getDemandDetail(societyId: string, demandId: string, flatId?: string) {
  const [d] = (await listDemandsById(societyId, demandId)).filter((x) => !flatId || x.flatId === flatId);
  if (!d) throw new AccountingError("Demand not found", "NOT_FOUND", 404);
  const [items, allocs, penalties] = await Promise.all([
    db
      .select({
        id: maintenanceDemandItems.id,
        headId: maintenanceDemandItems.headId,
        description: maintenanceDemandItems.description,
        amount: maintenanceDemandItems.amount,
        calculationMethod: maintenanceDemandItems.calculationMethod,
        rate: maintenanceDemandItems.rate,
        quantity: maintenanceDemandItems.quantity,
        unitTypeName: maintenanceDemandItems.unitTypeName,
      })
      .from(maintenanceDemandItems)
      .where(and(eq(maintenanceDemandItems.societyId, societyId), eq(maintenanceDemandItems.demandId, demandId))),
    db
      .select({
        id: paymentAllocations.id,
        paymentId: paymentAllocations.paymentId,
        amount: paymentAllocations.allocatedAmount,
        principal: paymentAllocations.principalAmount,
        interest: paymentAllocations.interestAmount,
        type: paymentAllocations.allocationType,
        reversedAt: paymentAllocations.reversedAt,
        createdAt: paymentAllocations.createdAt,
        paymentDate: payments.paymentDate,
        paymentMode: payments.paymentMode,
      })
      .from(paymentAllocations)
      .innerJoin(payments, and(eq(payments.societyId, paymentAllocations.societyId), eq(payments.id, paymentAllocations.paymentId)))
      .where(and(eq(paymentAllocations.societyId, societyId), eq(paymentAllocations.demandId, demandId)))
      .orderBy(asc(paymentAllocations.createdAt)),
    listPenalties(societyId, demandId),
  ]);
  return { demand: d, items, allocations: allocs, penalties };
}

async function listDemandsById(societyId: string, demandId: string) {
  const res = await db.execute(sql`
    SELECT d.id, d.flat_id, d.demand_number, d.billing_month, d.billing_year, d.period_months,
           d.bill_date::text AS bill_date, d.due_date::text AS due_date,
           d.principal_amount::text AS principal_amount, d.interest_amount::text AS interest_amount, d.penalty_amount::text AS penalty_amount,
           d.total_amount::text AS total_amount, d.status, d.billing_run_id, d.journal_entry_id, d.cancel_reason,
           d.demand_type, d.extra_reason,
           COALESCE(SUM(a.allocated_amount) FILTER (WHERE a.reversed_at IS NULL), 0)::text AS paid
    FROM maintenance_demands d
    LEFT JOIN payment_allocations a ON a.society_id = d.society_id AND a.demand_id = d.id
    WHERE d.society_id = ${societyId} AND d.id = ${demandId}
    GROUP BY d.id`);
  const rows = res.rows as unknown as DemandRow[];
  const labels = new Map((await getFlatLabels(db, societyId, rows.map((r) => r.flat_id))).map((f) => [f.id, f.label]));
  return rows.map((r) => decorate(r, labels, todayIst()));
}

// =============================================================================================
// Cancellation (correction entry; the original bill and its journal stay untouched)
// =============================================================================================

export async function cancelDemand(input: {
  societyId: string;
  userId: string;
  demandId: string;
  reason: string;
  cancelDate?: string;
}) {
  const reason = input.reason?.trim();
  if (!reason) throw new AccountingError("A reason is required to cancel a bill", "REASON_REQUIRED", 400);
  const { societyId } = input;
  return db.transaction(async (tx) => {
    const [d0] = await tx
      .select({ flatId: maintenanceDemands.flatId })
      .from(maintenanceDemands)
      .where(and(eq(maintenanceDemands.societyId, societyId), eq(maintenanceDemands.id, input.demandId)))
      .limit(1);
    if (!d0) throw new AccountingError("Demand not found", "NOT_FOUND", 404);
    await lockFlats(tx, societyId, [d0.flatId]);
    await tx.execute(sql`SELECT id FROM maintenance_demands WHERE society_id = ${societyId} AND id = ${input.demandId} FOR UPDATE`);
    const [d] = await tx
      .select()
      .from(maintenanceDemands)
      .where(and(eq(maintenanceDemands.societyId, societyId), eq(maintenanceDemands.id, input.demandId)))
      .limit(1);
    if (d.status === "cancelled") throw new AccountingError("This bill is already cancelled", "INVALID_STATE", 409);

    const [{ n }] = (
      await tx.execute(sql`
        SELECT COUNT(*)::int AS n FROM payment_allocations
        WHERE society_id = ${societyId} AND demand_id = ${d.id} AND reversed_at IS NULL`)
    ).rows as Array<{ n: number }>;
    if (n > 0) {
      throw new AccountingError(
        "Payments are already allocated to this bill. Reverse those payments first, then cancel the bill",
        "HAS_ALLOCATIONS",
        409
      );
    }
    const date = input.cancelDate ?? todayIst();
    if (!isValidIsoDate(date)) throw new AccountingError("cancelDate must be YYYY-MM-DD", "INVALID_DATE", 400);
    if (date < d.billDate) throw new AccountingError("Cancellation date cannot be before the bill date", "INVALID_DATE", 400);
    const lastPenalty = await lastPenaltyDate(tx, societyId, d.id);
    if (lastPenalty && date < lastPenalty) {
      throw new AccountingError(`Cancellation date cannot be before the bill's last late penalty (${lastPenalty})`, "INVALID_DATE", 400);
    }

    const acc = await getSystemAccounts(tx, societyId);
    const items = await tx
      .select()
      .from(maintenanceDemandItems)
      .where(and(eq(maintenanceDemandItems.societyId, societyId), eq(maintenanceDemandItems.demandId, d.id)));
    const heads = await tx.select().from(maintenanceHeads).where(eq(maintenanceHeads.societyId, societyId));
    const headMap = new Map(heads.map((h) => [h.id, h]));
    const [flat] = await getFlatLabels(tx, societyId, [d.flatId]);
    const narration = `Cancel ${d.demandNumber} · Flat ${flat?.label ?? ""}`;
    const lines: JournalLineInput[] = [];
    for (const it of items) {
      const h = headMap.get(it.headId);
      lines.push({
        accountId: it.accountId ?? h!.incomeAccountId,
        debit: it.amount,
        fundId: it.accountId ? it.fundId : h!.fundId,
        narration,
      });
    }
    if (money(d.interestAmount).gt(0)) {
      lines.push({ accountId: acc.interest_income, debit: d.interestAmount, narration });
      lines.push({ accountId: acc.interest_receivable, credit: d.interestAmount, flatId: d.flatId, narration });
    }
    lines.push({ accountId: acc.maintenance_receivable, credit: d.principalAmount, flatId: d.flatId, narration });

    const { entry } = await postJournalEntry(
      {
        societyId,
        entryDate: date,
        description: `Cancellation of bill ${d.demandNumber}: ${reason}`.slice(0, 2000),
        sourceType: "maintenance_demand",
        sourceId: d.id,
        idempotencyKey: `demand-cancel:${d.id}`,
        voucherSeries: "MD",
        createdByUserId: input.userId,
        lines,
      },
      tx
    );
    const [updated] = await tx
      .update(maintenanceDemands)
      .set({
        status: "cancelled",
        cancelledAt: new Date(),
        cancelledByUserId: input.userId,
        cancelReason: reason.slice(0, 1000),
        cancellationJournalEntryId: entry.id,
      })
      .where(and(eq(maintenanceDemands.societyId, societyId), eq(maintenanceDemands.id, d.id)))
      .returning();
    return { demand: updated, journalEntryId: entry.id, voucherNumber: entry.voucherNumber };
  });
}
