import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  flatOccupancies,
  maintenanceDemandItems,
  maintenanceDemands,
  maintenanceHeads,
  maintenanceLatePenalties,
  paymentAllocations,
  payments,
  receipts,
  residents,
  societies,
} from "@/db/schema";
import { AccountingError } from "@/lib/accounting/errors";
import { fmt, money, ZERO } from "@/lib/accounting/money";
import { getFlatLabels, getSystemAccounts, todayIst } from "./common";
import { flatLedgerPosition, flatOpenItems } from "./allocation";
import { listDemands } from "./billing";
import { paidUpToLabels, payAheadView } from "./pay-ahead";
import { discountOfPayment } from "./year-discount";
import { getBillingCycle } from "./billing-frequency";
import { fromMonthIndex, monthIndexOfDate, periodLabel, periodStart } from "./period";
import { MODE_LABEL, publicPayment, type PaymentMode } from "./payments";

/** Current primary owner per flat (for registers and receipts). */
async function ownerNames(societyId: string): Promise<Map<string, string>> {
  const rows = await db
    .select({ flatId: flatOccupancies.flatId, name: residents.fullName, isPrimary: flatOccupancies.isPrimary, type: flatOccupancies.occupancyType })
    .from(flatOccupancies)
    .innerJoin(residents, and(eq(residents.societyId, flatOccupancies.societyId), eq(residents.id, flatOccupancies.residentId)))
    .where(and(eq(flatOccupancies.societyId, societyId), isNull(flatOccupancies.endDate)));
  const out = new Map<string, string>();
  for (const r of rows.sort((a, b) => Number(b.type === "primary_owner") - Number(a.type === "primary_owner") || Number(b.isPrimary) - Number(a.isPrimary))) {
    if (!out.has(r.flatId)) out.set(r.flatId, r.name);
  }
  return out;
}

/**
 * Flat-wise outstanding, derived ONLY from journal lines (receivables & advances carry flat_id),
 * plus overdue amounts from unpaid bills. Totals tie back to the control accounts.
 */
export async function flatOutstanding(params: { societyId: string; asOf?: string }) {
  const { societyId } = params;
  const acc = await getSystemAccounts(db, societyId);
  const res = await db.execute(sql`
    SELECT flat_id, account_id, (COALESCE(SUM(debit), 0) - COALESCE(SUM(credit), 0))::text AS bal
    FROM journal_lines
    WHERE society_id = ${societyId} AND flat_id IS NOT NULL
      AND account_id IN (${acc.maintenance_receivable}, ${acc.interest_receivable}, ${acc.member_advances})
      ${params.asOf ? sql`AND entry_date <= ${params.asOf}` : sql``}
      AND EXISTS (SELECT 1 FROM journal_entries je WHERE je.society_id = journal_lines.society_id AND je.id = journal_lines.journal_entry_id AND je.status IN ('posted','reversed'))
    GROUP BY flat_id, account_id`);
  const bal = new Map<string, { m: typeof ZERO; i: typeof ZERO; a: typeof ZERO }>();
  for (const r of res.rows as Array<{ flat_id: string; account_id: string; bal: string }>) {
    const cur = bal.get(r.flat_id) ?? { m: ZERO, i: ZERO, a: ZERO };
    const v = money(r.bal);
    if (r.account_id === acc.maintenance_receivable) cur.m = v;
    else if (r.account_id === acc.interest_receivable) cur.i = v;
    else cur.a = v.negated();
    bal.set(r.flat_id, cur);
  }
  const today = todayIst();
  const overdueRes = await db.execute(sql`
    SELECT d.flat_id, SUM(d.total_amount - COALESCE(p.paid, 0))::text AS overdue, COUNT(*)::int AS bills
    FROM maintenance_demands d
    LEFT JOIN (
      SELECT demand_id, SUM(allocated_amount) AS paid FROM payment_allocations
      WHERE society_id = ${societyId} AND reversed_at IS NULL AND demand_id IS NOT NULL GROUP BY demand_id
    ) p ON p.demand_id = d.id
    WHERE d.society_id = ${societyId} AND d.status = 'posted' AND d.due_date < ${today}
      AND d.total_amount - COALESCE(p.paid, 0) > 0
    GROUP BY d.flat_id`);
  const overdue = new Map(
    (overdueRes.rows as Array<{ flat_id: string; overdue: string; bills: number }>).map((r) => [r.flat_id, r])
  );
  const pending = await db.execute(sql`
    SELECT flat_id, COUNT(*)::int AS n, SUM(amount)::text AS amt FROM payments
    WHERE society_id = ${societyId} AND status = 'pending_verification' GROUP BY flat_id`);
  const pend = new Map((pending.rows as Array<{ flat_id: string; n: number; amt: string }>).map((r) => [r.flat_id, r]));

  const [labels, owners, paidUpTo] = await Promise.all([
    getFlatLabels(db, societyId),
    ownerNames(societyId),
    paidUpToLabels(db, societyId),
  ]);
  let tm = ZERO, ti = ZERO, ta = ZERO, to = ZERO;
  const rows = labels.map((f) => {
    const b = bal.get(f.id) ?? { m: ZERO, i: ZERO, a: ZERO };
    const o = overdue.get(f.id);
    tm = tm.plus(b.m);
    ti = ti.plus(b.i);
    ta = ta.plus(b.a);
    to = to.plus(money(o?.overdue ?? "0"));
    return {
      flatId: f.id,
      flatLabel: f.label,
      ownerName: owners.get(f.id) ?? null,
      maintenanceDue: fmt(b.m),
      interestDue: fmt(b.i),
      advance: fmt(b.a),
      net: fmt(b.m.plus(b.i).minus(b.a)),
      /** Last month fully paid as of today, e.g. "March 2028"; null when nothing is billed or old dues are pending. */
      paidUpTo: paidUpTo.get(f.id) ?? null,
      overdue: fmt(money(o?.overdue ?? "0")),
      overdueBills: o?.bills ?? 0,
      pendingVerification: pend.get(f.id)?.n ?? 0,
      pendingAmount: fmt(money(pend.get(f.id)?.amt ?? "0")),
    };
  });
  return {
    asOf: params.asOf ?? today,
    rows,
    totals: {
      maintenanceDue: fmt(tm),
      interestDue: fmt(ti),
      advance: fmt(ta),
      net: fmt(tm.plus(ti).minus(ta)),
      overdue: fmt(to),
    },
  };
}

export async function collectionSummary(societyId: string) {
  const today = todayIst();
  const monthStart = today.slice(0, 8) + "01";
  const now = monthIndexOfDate(today);
  const { frequency, fyStartMonth } = await getBillingCycle(db, societyId);
  const period = fromMonthIndex(periodStart(now, frequency, fyStartMonth));
  const [r] = (
    await db.execute(sql`
      SELECT
        COALESCE(SUM(amount) FILTER (WHERE status = 'approved' AND payment_date >= ${monthStart}), 0)::text AS collected_month,
        COUNT(*) FILTER (WHERE status = 'pending_verification')::int AS pending_count,
        COALESCE(SUM(amount) FILTER (WHERE status = 'pending_verification'), 0)::text AS pending_amount
      FROM payments WHERE society_id = ${societyId}`)
  ).rows as Array<{ collected_month: string; pending_count: number; pending_amount: string }>;
  const [b] = (
    await db.execute(sql`
      SELECT COALESCE(SUM(total_amount), 0)::text AS billed_month FROM maintenance_demands
      WHERE society_id = ${societyId} AND status = 'posted'
        AND billing_year * 12 + billing_month - 1 <= ${now}
        AND billing_year * 12 + billing_month - 1 + period_months > ${now}`)
  ).rows as Array<{ billed_month: string }>;
  return {
    collectedThisMonth: r.collected_month,
    /** Bills covering the current month (a quarterly bill counts in each of its months). */
    billedThisMonth: b.billed_month,
    /** null for monthly billing; otherwise the current period, e.g. "Apr–Jun 2027". */
    currentPeriodLabel: frequency === 1 ? null : periodLabel(period.year, period.month, frequency),
    pendingVerificationCount: r.pending_count,
    pendingVerificationAmount: r.pending_amount,
  };
}

/** Everything the resident portal shows for one flat. Read-only. */
export async function residentDues(societyId: string, flatId: string) {
  const acc = await getSystemAccounts(db, societyId).catch(() => null);
  const [flat] = await getFlatLabels(db, societyId, [flatId]);
  if (!flat) throw new AccountingError("Flat not found", "NOT_FOUND", 404);
  const position = acc ? await flatLedgerPosition(db, societyId, flatId, acc) : null;
  const demands = acc ? await listDemands({ societyId, flatId, limit: 36 }) : [];
  const pays = await db
    .select({ payment: payments, receiptId: receipts.id, receiptNumber: receipts.receiptNumber, receiptStatus: receipts.status })
    .from(payments)
    .leftJoin(receipts, and(eq(receipts.societyId, payments.societyId), eq(receipts.paymentId, payments.id)))
    .where(and(eq(payments.societyId, societyId), eq(payments.flatId, flatId)))
    .orderBy(desc(payments.createdAt))
    .limit(50);
  const [owners, payAhead] = await Promise.all([ownerNames(societyId), acc ? payAheadView(db, societyId, flatId) : null]);
  const overdue = demands.filter((d) => d.overdue).reduce((s, d) => s.plus(money(d.balance)), ZERO);
  return {
    flat: { id: flat.id, label: flat.label, flatNumber: flat.flatNumber, wingName: flat.wingName, buildingName: flat.buildingName, ownerName: owners.get(flatId) ?? null },
    accountingReady: !!acc,
    summary: position
      ? {
          maintenanceDue: fmt(position.maintenanceReceivable),
          interestDue: fmt(position.interestReceivable),
          advance: fmt(position.advance),
          net: fmt(position.net),
          /** What "Pay now" suggests: never negative. */
          payable: fmt(position.net.gt(0) ? position.net : ZERO),
          overdue: fmt(overdue),
        }
      : null,
    payAhead,
    demands,
    payments: pays
      .filter((p) => p.payment.status !== "initiated")
      .map((p) => ({
        ...publicPayment(p.payment),
        receiptId: p.receiptStatus === "issued" ? p.receiptId : null,
        receiptNumber: p.receiptNumber,
        receiptStatus: p.receiptStatus,
      })),
  };
}

// ---------------------------------------------------------------------------------------------
// Receipts
// ---------------------------------------------------------------------------------------------

export async function listReceipts(params: { societyId: string; flatId?: string; from?: string; to?: string; limit?: number }) {
  const res = await db.execute(sql`
    SELECT r.id, r.receipt_number, r.receipt_date::text AS receipt_date, r.amount::text AS amount, r.status,
           r.flat_id, p.payment_mode, p.utr_reference, p.cheque_number, p.id AS payment_id
    FROM receipts r JOIN payments p ON p.society_id = r.society_id AND p.id = r.payment_id
    WHERE r.society_id = ${params.societyId}
      ${params.flatId ? sql`AND r.flat_id = ${params.flatId}` : sql``}
      ${params.from ? sql`AND r.receipt_date >= ${params.from}` : sql``}
      ${params.to ? sql`AND r.receipt_date <= ${params.to}` : sql``}
    ORDER BY r.receipt_date DESC, r.receipt_number DESC
    LIMIT ${Math.min(params.limit ?? 500, 2000)}`);
  const rows = res.rows as Array<{
    id: string; receipt_number: string; receipt_date: string; amount: string; status: string; flat_id: string;
    payment_mode: string; utr_reference: string | null; cheque_number: string | null; payment_id: string;
  }>;
  const labels = new Map((await getFlatLabels(db, params.societyId, [...new Set(rows.map((r) => r.flat_id))])).map((f) => [f.id, f.label]));
  const issued = rows.filter((r) => r.status === "issued").reduce((s, r) => s.plus(money(r.amount)), ZERO);
  return {
    receipts: rows.map((r) => ({
      id: r.id,
      receiptNumber: r.receipt_number,
      receiptDate: r.receipt_date,
      amount: r.amount,
      status: r.status,
      flatId: r.flat_id,
      flatLabel: labels.get(r.flat_id) ?? "",
      paymentId: r.payment_id,
      paymentMode: r.payment_mode,
      reference: r.utr_reference ?? r.cheque_number,
    })),
    totalIssued: fmt(issued),
  };
}

export async function getReceipt(societyId: string, receiptId: string, flatId?: string) {
  const where = [eq(receipts.societyId, societyId), eq(receipts.id, receiptId)];
  if (flatId) where.push(eq(receipts.flatId, flatId));
  const [r] = await db.select().from(receipts).where(and(...where)).limit(1);
  if (!r) throw new AccountingError("Receipt not found", "NOT_FOUND", 404);
  const [[p], [society], [flat], owners, allocs, yearDiscount] = await Promise.all([
    db.select().from(payments).where(and(eq(payments.societyId, societyId), eq(payments.id, r.paymentId))).limit(1),
    db
      .select({
        name: societies.name,
        code: societies.code,
        registrationNumber: societies.registrationNumber,
        addressLine1: societies.addressLine1,
        addressLine2: societies.addressLine2,
        city: societies.city,
        state: societies.state,
        pincode: societies.pincode,
        contactPhone: societies.contactPhone,
        contactEmail: societies.contactEmail,
      })
      .from(societies)
      .where(eq(societies.id, societyId))
      .limit(1),
    getFlatLabels(db, societyId, [r.flatId]),
    ownerNames(societyId),
    db
      .select({
        amount: paymentAllocations.allocatedAmount,
        principal: paymentAllocations.principalAmount,
        interest: paymentAllocations.interestAmount,
        type: paymentAllocations.allocationType,
        reversedAt: paymentAllocations.reversedAt,
        demandId: maintenanceDemands.id,
        demandNumber: maintenanceDemands.demandNumber,
        billingMonth: maintenanceDemands.billingMonth,
        billingYear: maintenanceDemands.billingYear,
        periodMonths: maintenanceDemands.periodMonths,
        billTotal: maintenanceDemands.totalAmount,
        billInterest: maintenanceDemands.interestAmount,
        billPenalty: maintenanceDemands.penaltyAmount,
      })
      .from(paymentAllocations)
      .leftJoin(maintenanceDemands, and(eq(maintenanceDemands.societyId, paymentAllocations.societyId), eq(maintenanceDemands.id, paymentAllocations.demandId)))
      .where(and(eq(paymentAllocations.societyId, societyId), eq(paymentAllocations.paymentId, r.paymentId), eq(paymentAllocations.allocationType, "payment"))),
    discountOfPayment(societyId, r.paymentId),
  ]);
  const allocated = allocs.reduce((s, a) => s.plus(money(a.amount)), ZERO);
  // The charge lines of each bill this payment settled (e.g. Maintenance ₹2,000 + Sinking fund ₹500),
  // so the receipt shows what was paid for, not just a bill number.
  const demandIds = [...new Set(allocs.map((a) => a.demandId).filter((x): x is string => !!x))];
  const itemRows = demandIds.length
    ? await db
        .select({ demandId: maintenanceDemandItems.demandId, description: maintenanceDemandItems.description, amount: maintenanceDemandItems.amount })
        .from(maintenanceDemandItems)
        .leftJoin(maintenanceHeads, and(eq(maintenanceHeads.societyId, maintenanceDemandItems.societyId), eq(maintenanceHeads.id, maintenanceDemandItems.headId)))
        .where(and(eq(maintenanceDemandItems.societyId, societyId), inArray(maintenanceDemandItems.demandId, demandIds)))
        .orderBy(asc(maintenanceHeads.displayOrder), asc(maintenanceDemandItems.description))
    : [];
  // Penalties as they stood when the receipt was issued: a later one must not change an old receipt.
  const issued = sql`(SELECT r.created_at FROM receipts r WHERE r.society_id = ${societyId} AND r.id = ${r.id})`;
  const penaltyRows = demandIds.length
    ? await db
        .select({ demandId: maintenanceLatePenalties.demandId, amount: sql<string>`SUM(${maintenanceLatePenalties.amount})::text` })
        .from(maintenanceLatePenalties)
        .where(
          and(
            eq(maintenanceLatePenalties.societyId, societyId),
            inArray(maintenanceLatePenalties.demandId, demandIds),
            sql`${maintenanceLatePenalties.createdAt} <= ${issued}`,
            sql`(${maintenanceLatePenalties.waivedAt} IS NULL OR ${maintenanceLatePenalties.waivedAt} > ${issued})`
          )
        )
        .groupBy(maintenanceLatePenalties.demandId)
    : [];
  const penaltyThen = new Map(penaltyRows.map((p) => [p.demandId, money(p.amount)]));
  const itemsByDemand = new Map<string, Array<{ description: string; amount: string }>>();
  for (const it of itemRows) {
    const list = itemsByDemand.get(it.demandId) ?? [];
    list.push({ description: it.description, amount: it.amount });
    itemsByDemand.set(it.demandId, list);
  }
  return {
    receipt: {
      id: r.id,
      receiptNumber: r.receiptNumber,
      receiptDate: r.receiptDate,
      amount: r.amount,
      amountInWords: amountInWords(r.amount),
      status: r.status,
      cancelledAt: r.cancelledAt,
    },
    society: society ?? null,
    flat: { id: r.flatId, label: flat?.label ?? "", ownerName: owners.get(r.flatId) ?? null },
    payment: {
      id: p.id,
      mode: p.paymentMode,
      modeLabel: MODE_LABEL[p.paymentMode as PaymentMode] ?? p.paymentMode,
      paymentDate: p.paymentDate,
      reference: p.utrReference ?? p.chequeNumber ?? p.gatewayPaymentId,
    },
    allocations: allocs.map((a) => ({
      label: a.demandNumber ? `${a.demandNumber} · ${periodLabel(a.billingYear!, a.billingMonth!, a.periodMonths!)}` : "Previous dues (opening balance)",
      amount: a.amount,
      principal: a.principal,
      interest: a.interest,
      bill: a.demandId
        ? {
            total: fmt(money(a.billTotal!).minus(money(a.billPenalty!)).plus(penaltyThen.get(a.demandId) ?? ZERO)),
            interest: fmt(money(a.billInterest!).minus(money(a.billPenalty!))),
            penalty: fmt(penaltyThen.get(a.demandId) ?? ZERO),
            items: itemsByDemand.get(a.demandId) ?? [],
          }
        : null,
    })),
    advance: fmt(money(r.amount).minus(allocated)),
    yearDiscount,
  };
}

// ---------------------------------------------------------------------------------------------
// Indian-system amount in words: 125000.50 -> "Rupees One Lakh Twenty-Five Thousand and Fifty Paise Only"
// ---------------------------------------------------------------------------------------------

const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve",
  "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

function twoDigits(n: number): string {
  if (n < 20) return ONES[n];
  return TENS[Math.floor(n / 10)] + (n % 10 ? "-" + ONES[n % 10] : "");
}
function threeDigits(n: number): string {
  const h = Math.floor(n / 100);
  const r = n % 100;
  return [h ? `${ONES[h]} Hundred` : "", r ? twoDigits(r) : ""].filter(Boolean).join(" ");
}

export function amountInWords(value: string): string {
  const [rupeeStr, paiseStr = "00"] = fmt(money(value)).split(".");
  // Integer rupees <= 999,999,999,999 (NUMERIC(14,2)) are exact in a JS number.
  let n = Number(rupeeStr);
  const parts: string[] = [];
  const crore = Math.floor(n / 10000000);
  n %= 10000000;
  const lakh = Math.floor(n / 100000);
  n %= 100000;
  const thousand = Math.floor(n / 1000);
  const rest = n % 1000;
  if (crore) parts.push(`${crore > 999 ? String(crore) : threeDigits(crore)} Crore`);
  if (lakh) parts.push(`${twoDigits(lakh)} Lakh`);
  if (thousand) parts.push(`${twoDigits(thousand)} Thousand`);
  if (rest) parts.push(threeDigits(rest));
  const rupees = parts.length ? parts.join(" ") : "Zero";
  const paise = Number(paiseStr);
  return `Rupees ${rupees}${paise ? ` and ${twoDigits(paise)} Paise` : ""} Only`;
}

/**
 * What one flat owes right now, item by item (oldest first), for the manual-allocation screen.
 * Same derivation the posting code uses, so what staff see is exactly what will be accepted.
 */
export async function flatDuesBreakdown(societyId: string, flatId: string) {
  const [flat] = await getFlatLabels(db, societyId, [flatId]);
  if (!flat) throw new AccountingError("Flat not found", "NOT_FOUND", 404);
  const acc = await getSystemAccounts(db, societyId);
  const [position, items, payAhead] = await Promise.all([
    flatLedgerPosition(db, societyId, flatId, acc),
    flatOpenItems(db, societyId, flatId, acc),
    payAheadView(db, societyId, flatId),
  ]);
  return {
    payAhead,
    flat: { id: flat.id, label: flat.label },
    position: {
      maintenanceDue: fmt(position.maintenanceReceivable),
      interestDue: fmt(position.interestReceivable),
      advance: fmt(position.advance),
      net: fmt(position.net),
    },
    items: items.map((i) => ({
      demandId: i.demandId,
      demandNumber: i.demandNumber,
      billDate: i.billDate,
      dueDate: i.dueDate,
      principalDue: fmt(i.principalDue),
      interestDue: fmt(i.interestDue),
      totalDue: fmt(i.principalDue.plus(i.interestDue)),
    })),
  };
}
