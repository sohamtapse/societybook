import { sql } from "drizzle-orm";
import { db } from "@/db";
import { AccountingError } from "@/lib/accounting/errors";
import { isValidIsoDate } from "@/lib/accounting/dates";
import { money, sumMoney } from "@/lib/accounting/money";
import { todayIst } from "@/lib/services/collections/common";
import { listVendorsWithBalances } from "./vendors";
import { ALWAYS, excludeClosingFrom } from "@/lib/services/reports/common";

function assertRange(from: string | undefined, to: string) {
  if (!isValidIsoDate(to)) throw new AccountingError("to must be YYYY-MM-DD", "INVALID_DATE", 400);
  if (from && !isValidIsoDate(from)) throw new AccountingError("from must be YYYY-MM-DD", "INVALID_DATE", 400);
  if (from && from > to) throw new AccountingError("from must be on or before to", "INVALID_DATE", 400);
}

const m = (v: unknown) => money(String(v ?? "0"));

/**
 * Expense by category (expense ledgers) for a period, from posted journal lines — so cancelled bills
 * (entry + reversal) net to zero and manual journals are included.
 */
export async function expenseByCategory(params: { societyId: string; from?: string; to: string }) {
  assertRange(params.from, params.to);
  const res = await db.execute(sql`
    SELECT a.id, a.code, a.name,
           COALESCE(SUM(l.debit), 0) - COALESCE(SUM(l.credit), 0) AS net
    FROM journal_lines l
    JOIN journal_entries e ON e.society_id = l.society_id AND e.id = l.journal_entry_id
    JOIN chart_of_accounts a ON a.society_id = l.society_id AND a.id = l.account_id
    WHERE l.society_id = ${params.societyId} AND a.account_type = 'expense'
      AND e.status IN ('posted','reversed')
      AND l.entry_date >= ${params.from ?? "0001-01-01"} AND l.entry_date <= ${params.to}
      AND ${excludeClosingFrom(sql`e`, ALWAYS)}
    GROUP BY a.id, a.code, a.name
    HAVING COALESCE(SUM(l.debit), 0) - COALESCE(SUM(l.credit), 0) <> 0
    ORDER BY a.code`);
  const rows = (res.rows as Array<{ id: string; code: string; name: string; net: string }>).map((r) => ({
    accountId: r.id,
    code: r.code,
    name: r.name,
    amount: m(r.net).toFixed(2),
  }));
  return {
    from: params.from ?? null,
    to: params.to,
    rows,
    total: sumMoney(rows.map((r) => money(r.amount))).toFixed(2),
  };
}

const BUCKETS = [
  { key: "notDue", label: "Not yet due" },
  { key: "d0_30", label: "1–30 days" },
  { key: "d31_60", label: "31–60 days" },
  { key: "d61_90", label: "61–90 days" },
  { key: "d90plus", label: "Over 90 days" },
] as const;
type BucketKey = (typeof BUCKETS)[number]["key"];

/** Open vendor bills grouped by how overdue they are (due date, or bill date when none). */
export async function payablesAging(params: { societyId: string; asOf?: string }) {
  const asOf = params.asOf ?? todayIst();
  if (!isValidIsoDate(asOf)) throw new AccountingError("asOf must be YYYY-MM-DD", "INVALID_DATE", 400);
  const res = await db.execute(sql`
    SELECT b.id, b.reference_number, b.bill_number, b.bill_date::text AS bill_date, b.due_date::text AS due_date,
           b.total_amount, b.vendor_id, v.name AS vendor_name,
           b.total_amount - COALESCE(a.paid, 0) AS outstanding,
           (${asOf}::date - COALESCE(b.due_date, b.bill_date)) AS days_overdue
    FROM bills b
    JOIN vendors v ON v.society_id = b.society_id AND v.id = b.vendor_id
    LEFT JOIN (
      SELECT bill_id, SUM(amount) AS paid FROM vendor_payment_allocations
      WHERE society_id = ${params.societyId} AND reversed_at IS NULL GROUP BY bill_id
    ) a ON a.bill_id = b.id
    WHERE b.society_id = ${params.societyId} AND b.bill_type = 'vendor_bill'
      AND b.status IN ('approved','partially_paid')
      AND b.total_amount - COALESCE(a.paid, 0) > 0
    ORDER BY COALESCE(b.due_date, b.bill_date), b.bill_date`);
  const totals: Record<BucketKey, ReturnType<typeof money>> = {
    notDue: money(0),
    d0_30: money(0),
    d31_60: money(0),
    d61_90: money(0),
    d90plus: money(0),
  };
  const bills = (res.rows as Array<Record<string, string | number | null>>).map((r) => {
    const days = Number(r.days_overdue);
    const bucket: BucketKey = days <= 0 ? "notDue" : days <= 30 ? "d0_30" : days <= 60 ? "d31_60" : days <= 90 ? "d61_90" : "d90plus";
    const outstanding = m(r.outstanding);
    totals[bucket] = totals[bucket].plus(outstanding);
    return {
      billId: String(r.id),
      referenceNumber: r.reference_number as string | null,
      billNumber: r.bill_number as string | null,
      billDate: String(r.bill_date),
      dueDate: (r.due_date as string | null) ?? null,
      vendorId: String(r.vendor_id),
      vendorName: String(r.vendor_name),
      totalAmount: m(r.total_amount).toFixed(2),
      outstanding: outstanding.toFixed(2),
      daysOverdue: Math.max(days, 0),
      bucket,
    };
  });
  return {
    asOf,
    buckets: BUCKETS.map((b) => ({ ...b, amount: totals[b.key].toFixed(2) })),
    total: sumMoney(Object.values(totals)).toFixed(2),
    bills,
  };
}

/** Dashboard numbers for the Expenses page. */
export async function expensesOverview(params: { societyId: string; from?: string; to?: string }) {
  const to = params.to ?? todayIst();
  const counts = await db.execute(sql`
    SELECT status, bill_type, COUNT(*)::int AS n, COALESCE(SUM(total_amount), 0) AS total
    FROM bills WHERE society_id = ${params.societyId}
    GROUP BY status, bill_type`);
  const byStatus: Record<string, { count: number; total: string }> = {};
  for (const r of counts.rows as Array<{ status: string; n: number; total: string }>) {
    const cur = byStatus[r.status] ?? { count: 0, total: "0.00" };
    byStatus[r.status] = { count: cur.count + Number(r.n), total: m(cur.total).plus(m(r.total)).toFixed(2) };
  }
  const vendorsList = await listVendorsWithBalances(params.societyId, { includeInactive: true });
  const payables = sumMoney(vendorsList.map((v) => money(v.ledgerBalance)).filter((x) => x.gt(0)));
  const advances = sumMoney(vendorsList.map((v) => money(v.ledgerBalance)).filter((x) => x.lt(0))).abs();
  const overdue = sumMoney(vendorsList.map((v) => money(v.overdueAmount)));
  const spend = await expenseByCategory({ societyId: params.societyId, from: params.from, to });
  return {
    bills: byStatus,
    pendingApproval: byStatus.pending_approval ?? { count: 0, total: "0.00" },
    payables: payables.toFixed(2),
    vendorAdvances: advances.toFixed(2),
    overdue: overdue.toFixed(2),
    expense: spend,
  };
}
