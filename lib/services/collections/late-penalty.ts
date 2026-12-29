import Decimal from "decimal.js";
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { maintenanceDemands, maintenanceLatePenalties, societySettings } from "@/db/schema";
import { AccountingError } from "@/lib/accounting/errors";
import { fmt, money, ZERO } from "@/lib/accounting/money";
import { postJournalEntry, type JournalLineInput } from "@/lib/services/accounting/posting";
import type { DbOrTx, DbTx } from "@/lib/services/accounting/types";
import { getFlatLabels, getSystemAccounts, lockFlats, todayIst, type SystemAccounts } from "./common";
import { monthIndex, monthLabelOf, monthsBefore, periodLabel } from "./period";
import type { PenaltyTerms, PenaltyType } from "./penalty-terms";

/**
 * Late penalty: a fixed amount, or a percentage of the unpaid maintenance, added to a regular bill
 * for each month it stays unpaid past its due date. It is charged when the flat's next regular bill
 * is generated and stays with the late bill (January unpaid until March: January carries February's
 * and March's penalty). Rules:
 *
 * - Months counted: those after the flat's previous regular bill, up to the new bill's month. So each
 *   month is charged once, also when bills cover several months or a month's billing was missed.
 * - Checked on the new bill's date and on the same day of the earlier months: the due date must have
 *   passed and some maintenance must still have been unpaid then.
 * - Never before the day the society turned it on, never on interest or on an earlier penalty, never
 *   on extra bills, and never above the society's limit per bill.
 * - A month that was removed (waived) is not charged again.
 */

const MAX_MONTHS = 120;
const CHUNK = 200; // journal lines per entry (entries are capped at 500 lines)

export interface PenaltyBill {
  /** First month the bill covers. */
  start: number;
  dueDate: string;
  principal: Decimal;
  /** Active settlements of principal, with the date the money counts from. */
  paid: Array<{ date: string; amount: Decimal }>;
  /** Months already charged, removed ones included. */
  charged: number[];
  /** Live penalties already on the bill. */
  penalties: Decimal;
}

export interface PenaltyMonth {
  month: number;
  date: string;
  unpaid: Decimal;
  amount: Decimal;
}

/** Pure. `month` = first month of the new bill; `previous` = first month of the flat's regular bill before it. */
export function penaltyMonths(
  bill: PenaltyBill,
  next: { month: number; billDate: string; previous: number | null },
  terms: PenaltyTerms
): PenaltyMonth[] {
  if (terms.type === "none" || !terms.from) return [];
  const after = Math.max(bill.start, next.previous ?? bill.start);
  let room = terms.max === null ? null : money(terms.max).minus(bill.penalties);
  const out: PenaltyMonth[] = [];
  for (let k = Math.min(next.month - after, MAX_MONTHS) - 1; k >= 0; k--) {
    const month = next.month - k;
    const date = monthsBefore(next.billDate, k);
    if (date < terms.from || bill.dueDate >= date || bill.charged.includes(month)) continue;
    // On the bill date itself every settlement counts, as it does for late interest.
    const paid = bill.paid.filter((p) => k === 0 || p.date <= date).reduce((s, p) => s.plus(p.amount), ZERO);
    const unpaid = bill.principal.minus(paid);
    if (unpaid.lte(0)) continue;
    let amount =
      terms.type === "fixed"
        ? money(terms.value)
        : unpaid.times(money(terms.value)).dividedBy(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    if (room !== null && amount.gt(room)) amount = room;
    if (amount.lte(0)) continue;
    if (room !== null) room = room.minus(amount);
    out.push({ month, date, unpaid, amount });
  }
  return out;
}

export async function getPenaltyTerms(conn: DbOrTx, societyId: string): Promise<PenaltyTerms> {
  const [s] = await conn
    .select({
      type: societySettings.latePenaltyType,
      value: societySettings.latePenaltyValue,
      max: societySettings.latePenaltyMax,
      from: societySettings.latePenaltyFrom,
    })
    .from(societySettings)
    .where(eq(societySettings.societyId, societyId))
    .limit(1);
  if (!s || s.type === "none") return { type: "none", value: "0.00", max: null, from: null };
  return { ...s, type: s.type as PenaltyType };
}

/** Checks new terms from the settings screen; turning it on starts it today. */
export function nextPenaltyTerms(
  before: PenaltyTerms,
  input: { type: PenaltyType; value?: string; max?: string | null }
): PenaltyTerms {
  if (input.type === "none") return { type: "none", value: "0.00", max: null, from: null };
  const invalid = (message: string) => new AccountingError(message, "INVALID_PENALTY", 400);
  const value = money(input.value || "0");
  if (value.lte(0)) throw invalid("Enter the late penalty (more than 0), or choose No late penalty");
  if (input.type === "percent" && value.gt(100)) throw invalid("The late penalty cannot be more than 100% a month");
  if (value.gt(100000)) throw invalid("The late penalty is too large");
  const max = input.max ? money(input.max) : null;
  if (max && max.lte(0)) throw invalid("The most per bill must be more than 0, or left empty for no limit");
  if (max && input.type === "fixed" && max.lt(value)) throw invalid("The most per bill cannot be less than one month's penalty");
  return { type: input.type, value: fmt(value), max: max && fmt(max), from: before.type === "none" ? todayIst() : before.from };
}

export interface PlannedPenalty {
  demandId: string;
  demandNumber: string;
  periodLabel: string;
  amount: string;
  months: Array<{ month: number; label: string; date: string; unpaid: string; amount: string }>;
}

/** Penalties a new regular bill of `month` dated `billDate` brings to each flat's earlier bills. */
export async function planPenalties(
  conn: DbOrTx,
  societyId: string,
  next: { month: number; billDate: string },
  terms: PenaltyTerms
): Promise<Map<string, PlannedPenalty[]>> {
  const out = new Map<string, PlannedPenalty[]>();
  if (terms.type === "none") return out;
  const start = sql`(d.billing_year * 12 + d.billing_month - 1)`;
  // Money counts from the day it was paid; an advance, from the day it was used on the bill.
  const bills = await conn.execute(sql`
    SELECT d.id, d.flat_id, d.demand_number, d.billing_year, d.billing_month, d.period_months, d.due_date::text AS due_date,
           d.principal_amount::text AS principal, d.penalty_amount::text AS penalties,
           COALESCE((SELECT json_agg(json_build_object(
               'date', CASE WHEN a.allocation_type = 'advance' THEN je.entry_date ELSE p.payment_date END,
               'amount', a.principal_amount::text))
             FROM payment_allocations a
             JOIN payments p ON p.society_id = a.society_id AND p.id = a.payment_id
             LEFT JOIN journal_entries je ON je.society_id = a.society_id AND je.id = a.journal_entry_id
             WHERE a.society_id = d.society_id AND a.demand_id = d.id AND a.reversed_at IS NULL), '[]') AS paid,
           COALESCE((SELECT json_agg(l.charge_month) FROM maintenance_late_penalties l
             WHERE l.society_id = d.society_id AND l.demand_id = d.id), '[]') AS charged
    FROM maintenance_demands d
    WHERE d.society_id = ${societyId} AND d.status = 'posted' AND d.demand_type = 'regular'
      AND d.due_date < ${next.billDate} AND ${start} < ${next.month}
    ORDER BY d.bill_date, d.demand_number`);
  const last = await conn.execute(sql`
    SELECT d.flat_id, MAX(${start})::int AS previous FROM maintenance_demands d
    WHERE d.society_id = ${societyId} AND d.status = 'posted' AND d.demand_type = 'regular' AND ${start} < ${next.month}
    GROUP BY d.flat_id`);
  const previous = new Map((last.rows as Array<{ flat_id: string; previous: number }>).map((r) => [r.flat_id, r.previous]));
  for (const r of bills.rows as Array<{
    id: string;
    flat_id: string;
    demand_number: string;
    billing_year: number;
    billing_month: number;
    period_months: number;
    due_date: string;
    principal: string;
    penalties: string;
    paid: Array<{ date: string; amount: string }>;
    charged: number[];
  }>) {
    const months = penaltyMonths(
      {
        start: monthIndex(r.billing_year, r.billing_month),
        dueDate: r.due_date,
        principal: money(r.principal),
        paid: r.paid.map((p) => ({ date: p.date, amount: money(p.amount) })),
        charged: r.charged,
        penalties: money(r.penalties),
      },
      { ...next, previous: previous.get(r.flat_id) ?? null },
      terms
    );
    if (!months.length) continue;
    const list = out.get(r.flat_id) ?? [];
    list.push({
      demandId: r.id,
      demandNumber: r.demand_number,
      periodLabel: periodLabel(r.billing_year, r.billing_month, r.period_months),
      amount: fmt(months.reduce((s, m) => s.plus(m.amount), ZERO)),
      months: months.map((m) => ({
        month: m.month,
        label: monthLabelOf(m.month),
        date: m.date,
        unpaid: fmt(m.unpaid),
        amount: fmt(m.amount),
      })),
    });
    out.set(r.flat_id, list);
  }
  return out;
}

/**
 * Posts planned penalties: Dr Interest Receivable (flat) / Cr Interest on Overdue Dues. The caller
 * holds the flats' row locks. The bills' own amounts follow by a database trigger.
 */
export async function postPenaltiesInTx(
  tx: DbTx,
  p: {
    societyId: string;
    userId: string;
    runId: string;
    billDate: string;
    label: string;
    terms: PenaltyTerms;
    acc: SystemAccounts;
    flats: Array<{ flatId: string; flatLabel: string; penalties: PlannedPenalty[] }>;
  }
) {
  const rows = p.flats.flatMap((f) => f.penalties.map((x) => ({ ...x, flatId: f.flatId, flatLabel: f.flatLabel })));
  for (let k = 0; k * CHUNK < rows.length; k++) {
    const chunk = rows.slice(k * CHUNK, (k + 1) * CHUNK);
    const lines: JournalLineInput[] = chunk.map((r) => ({
      accountId: p.acc.interest_receivable,
      debit: r.amount,
      flatId: r.flatId,
      narration: `Late penalty · ${r.demandNumber} (${r.periodLabel}) · Flat ${r.flatLabel} · ${r.months.map((m) => m.label).join(", ")}`.slice(0, 500),
    }));
    lines.push({
      accountId: p.acc.interest_income,
      credit: fmt(chunk.reduce((s, r) => s.plus(money(r.amount)), ZERO)),
      narration: `Late penalty, billed with ${p.label}`,
    });
    const { entry } = await postJournalEntry(
      {
        societyId: p.societyId,
        entryDate: p.billDate,
        description: `Late penalty on unpaid bills, with the ${p.label} bills` + (rows.length > CHUNK ? ` (part ${k + 1})` : ""),
        sourceType: "maintenance_demand",
        sourceId: p.runId,
        idempotencyKey: `late-penalty:${p.runId}:${k + 1}`,
        voucherSeries: "MD",
        createdByUserId: p.userId,
        lines,
      },
      tx
    );
    await tx.insert(maintenanceLatePenalties).values(
      chunk.flatMap((r) =>
        r.months.map((m) => ({
          societyId: p.societyId,
          demandId: r.demandId,
          flatId: r.flatId,
          billingRunId: p.runId,
          chargeMonth: m.month,
          chargedOn: p.billDate,
          penaltyType: p.terms.type,
          value: p.terms.value,
          unpaidAmount: m.unpaid,
          amount: m.amount,
          journalEntryId: entry.id,
          createdByUserId: p.userId,
        }))
      )
    );
  }
}

/** Penalties of one bill, oldest month first (removed ones included). */
export async function listPenalties(societyId: string, demandId: string) {
  const rows = await db
    .select()
    .from(maintenanceLatePenalties)
    .where(and(eq(maintenanceLatePenalties.societyId, societyId), eq(maintenanceLatePenalties.demandId, demandId)))
    .orderBy(asc(maintenanceLatePenalties.chargeMonth));
  return rows.map((r) => ({
    id: r.id,
    monthLabel: monthLabelOf(r.chargeMonth),
    chargedOn: r.chargedOn,
    type: r.penaltyType as Exclude<PenaltyType, "none">,
    value: r.value,
    unpaid: r.unpaidAmount,
    amount: r.amount,
    waivedAt: r.waivedAt,
    waiveReason: r.waiveReason,
  }));
}

/** Removes penalties from a bill (all live ones when `penaltyIds` is omitted) with a correction entry. */
export async function waivePenalties(input: {
  societyId: string;
  userId: string;
  demandId: string;
  penaltyIds?: string[];
  reason: string;
}) {
  const { societyId, demandId } = input;
  const reason = input.reason?.trim() ?? "";
  if (reason.length < 3) {
    throw new AccountingError("Give a reason for removing the penalty (at least 3 characters)", "REASON_REQUIRED", 400);
  }
  return db.transaction(async (tx) => {
    const where = and(eq(maintenanceDemands.societyId, societyId), eq(maintenanceDemands.id, demandId));
    const [d0] = await tx.select({ flatId: maintenanceDemands.flatId }).from(maintenanceDemands).where(where).limit(1);
    if (!d0) throw new AccountingError("Bill not found", "NOT_FOUND", 404);
    await lockFlats(tx, societyId, [d0.flatId]);
    const [d] = await tx.select().from(maintenanceDemands).where(where).limit(1);
    if (d.status === "cancelled") throw new AccountingError("This bill is cancelled", "INVALID_STATE", 409);
    const live = await tx
      .select()
      .from(maintenanceLatePenalties)
      .where(
        and(
          eq(maintenanceLatePenalties.societyId, societyId),
          eq(maintenanceLatePenalties.demandId, demandId),
          isNull(maintenanceLatePenalties.waivedAt)
        )
      );
    const ids = input.penaltyIds ? new Set(input.penaltyIds) : null;
    const chosen = ids ? live.filter((r) => ids.has(r.id)) : live;
    if (!chosen.length || (ids && chosen.length !== ids.size)) {
      throw new AccountingError("That late penalty is not on this bill any more. Reload and try again", "NO_PENALTY", 409);
    }
    const total = chosen.reduce((s, r) => s.plus(money(r.amount)), ZERO);
    const [{ paid }] = (
      await tx.execute(sql`
        SELECT COALESCE(SUM(interest_amount), 0)::text AS paid FROM payment_allocations
        WHERE society_id = ${societyId} AND demand_id = ${demandId} AND reversed_at IS NULL`)
    ).rows as Array<{ paid: string }>;
    if (money(d.interestAmount).minus(total).lt(money(paid))) {
      throw new AccountingError(
        "This penalty is already paid, so it can't be removed. First reverse the payment, remove the penalty, then record the payment again",
        "PENALTY_PAID",
        409
      );
    }
    const acc = await getSystemAccounts(tx, societyId);
    const [flat] = await getFlatLabels(tx, societyId, [d.flatId]);
    const narration = `Late penalty removed · ${d.demandNumber} · Flat ${flat?.label ?? ""}`;
    // Never dated before the penalty itself (bills can be dated ahead).
    const date = [todayIst(), ...chosen.map((r) => r.chargedOn)].sort().at(-1)!;
    const { entry } = await postJournalEntry(
      {
        societyId,
        entryDate: date,
        description: `Late penalty removed from bill ${d.demandNumber}: ${reason}`.slice(0, 2000),
        sourceType: "maintenance_demand",
        sourceId: d.id,
        idempotencyKey: `late-penalty-waive:${randomUUID()}`,
        voucherSeries: "MD",
        createdByUserId: input.userId,
        lines: [
          { accountId: acc.interest_income, debit: fmt(total), narration },
          { accountId: acc.interest_receivable, credit: fmt(total), flatId: d.flatId, narration },
        ],
      },
      tx
    );
    await tx
      .update(maintenanceLatePenalties)
      .set({
        waivedAt: new Date(),
        waivedByUserId: input.userId,
        waiveReason: reason.slice(0, 1000),
        waiverJournalEntryId: entry.id,
      })
      .where(
        and(
          eq(maintenanceLatePenalties.societyId, societyId),
          inArray(maintenanceLatePenalties.id, chosen.map((r) => r.id))
        )
      );
    return { removed: fmt(total), voucherNumber: entry.voucherNumber };
  });
}

/** Date of the bill's latest live penalty: a cancellation cannot be dated before it. */
export async function lastPenaltyDate(conn: DbOrTx, societyId: string, demandId: string): Promise<string | null> {
  const r = await conn.execute(sql`
    SELECT MAX(charged_on)::text AS d FROM maintenance_late_penalties
    WHERE society_id = ${societyId} AND demand_id = ${demandId} AND waived_at IS NULL`);
  return (r.rows[0] as { d: string | null }).d;
}
