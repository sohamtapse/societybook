import type Decimal from "decimal.js";
import { sql } from "drizzle-orm";
import { money, ZERO } from "@/lib/accounting/money";
import type { DbOrTx } from "@/lib/services/accounting/types";
import { monthIndexOfDate, monthsBefore } from "./period";

/**
 * Principal on which late interest is due on a new regular bill, per flat.
 *
 * `overdue`     = principal of past-due bills still unpaid today (what the bill shows as overdue).
 * `principalMonths` = sum, over each monthly charge date, of the principal overdue on that date.
 * Interest = principalMonths x annual rate / 12.
 *
 * Monthly billing: one charge date, the bill date itself. That is the rule the system always had.
 * Longer periods: one charge date per month since the flat's previous regular bill, so a quarterly
 * society charges what it would have charged billing monthly. A bill paid two months late carries
 * two months, although it is no longer unpaid when the next quarter's bill is made. Months already
 * charged on the previous bill are never charged again.
 */
export interface OverdueBase {
  overdue: Decimal;
  principalMonths: Decimal;
  /** Charge dates on which something was overdue. */
  months: number;
}

/** More charge dates than this cannot come from normal use (ten years without a bill). */
const MAX_MONTHS = 120;

export interface OverdueBill {
  dueDate: string;
  principal: Decimal;
  /** Active settlements of principal, with the date the money counts from. */
  paid: Array<{ date: string; amount: Decimal }>;
}

/** Pure. `previousBillDate` = date of the flat's last live regular bill (null = none). */
export function overdueBase(bills: OverdueBill[], billDate: string, periodMonths: number, previousBillDate: string | null): OverdueBase {
  const late = bills.filter((b) => b.dueDate < billDate);
  const unpaidOn = (date: string | null) =>
    late
      .filter((b) => date === null || b.dueDate < date)
      .reduce((s, b) => {
        const paid = b.paid.filter((p) => date === null || p.date <= date).reduce((x, p) => x.plus(p.amount), ZERO);
        const left = b.principal.minus(paid);
        return left.gt(0) ? s.plus(left) : s;
      }, ZERO);

  const overdue = unpaidOn(null);
  if (periodMonths <= 1) return { overdue, principalMonths: overdue, months: overdue.gt(0) ? 1 : 0 };

  const steps = Math.min(
    MAX_MONTHS,
    previousBillDate === null ? MAX_MONTHS : Math.max(0, monthIndexOfDate(billDate) - monthIndexOfDate(previousBillDate))
  );
  let principalMonths = ZERO;
  let months = 0;
  for (let k = 0; k < steps; k++) {
    // On the bill date itself every settlement counts, as in monthly billing.
    const p = unpaidOn(k === 0 ? null : monthsBefore(billDate, k));
    if (p.gt(0)) {
      principalMonths = principalMonths.plus(p);
      months++;
    }
  }
  return { overdue, principalMonths, months };
}

export async function loadOverdueBases(
  conn: DbOrTx,
  societyId: string,
  billDate: string,
  periodMonths: number
): Promise<Map<string, OverdueBase>> {
  // Money counts from the day it was paid; an advance, from the day it was used on the bill.
  const [bills, last] = await Promise.all([
    conn.execute(sql`
      SELECT d.flat_id, d.due_date::text AS due_date, d.principal_amount::text AS principal,
             COALESCE(json_agg(json_build_object(
               'date', CASE WHEN a.allocation_type = 'advance' THEN je.entry_date ELSE p.payment_date END,
               'amount', a.principal_amount::text)) FILTER (WHERE a.id IS NOT NULL), '[]') AS paid
      FROM maintenance_demands d
      LEFT JOIN payment_allocations a ON a.society_id = d.society_id AND a.demand_id = d.id AND a.reversed_at IS NULL
      LEFT JOIN payments p ON p.society_id = a.society_id AND p.id = a.payment_id
      LEFT JOIN journal_entries je ON je.society_id = a.society_id AND je.id = a.journal_entry_id
      WHERE d.society_id = ${societyId} AND d.status = 'posted' AND d.due_date < ${billDate}
      GROUP BY d.id`),
    conn.execute(sql`
      SELECT flat_id, MAX(bill_date)::text AS bill_date FROM maintenance_demands
      WHERE society_id = ${societyId} AND status = 'posted' AND demand_type = 'regular' AND bill_date <= ${billDate}
      GROUP BY flat_id`),
  ]);
  const previous = new Map((last.rows as Array<{ flat_id: string; bill_date: string }>).map((r) => [r.flat_id, r.bill_date]));
  const byFlat = new Map<string, OverdueBill[]>();
  for (const r of bills.rows as Array<{
    flat_id: string;
    due_date: string;
    principal: string;
    paid: Array<{ date: string; amount: string }>;
  }>) {
    const list = byFlat.get(r.flat_id) ?? [];
    list.push({
      dueDate: r.due_date,
      principal: money(r.principal),
      paid: r.paid.map((p) => ({ date: p.date, amount: money(p.amount) })),
    });
    byFlat.set(r.flat_id, list);
  }
  return new Map([...byFlat].map(([flatId, list]) => [flatId, overdueBase(list, billDate, periodMonths, previous.get(flatId) ?? null)]));
}
