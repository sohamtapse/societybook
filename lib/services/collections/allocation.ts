import type Decimal from "decimal.js";
import { sql } from "drizzle-orm";
import { AccountingError } from "@/lib/accounting/errors";
import { fmt, money, parseMoney, ZERO } from "@/lib/accounting/money";
import type { DbOrTx } from "@/lib/services/accounting/types";
import type { SystemAccounts } from "./common";

/**
 * An amount the flat still owes. `demandId = null` is the "opening / un-billed" item: receivable
 * balance in the ledger that no posted demand explains (e.g. opening dues migrated in M3).
 * Everything here is DERIVED from journal lines + active allocations; nothing is cached.
 */
export interface OpenItem {
  demandId: string | null;
  demandNumber: string | null;
  billDate: string | null;
  dueDate: string | null;
  principalDue: Decimal;
  interestDue: Decimal;
}

export interface FlatPosition {
  /** Debit balance of Maintenance Receivable for the flat (ledger). */
  maintenanceReceivable: Decimal;
  /** Debit balance of Interest Receivable for the flat (ledger). */
  interestReceivable: Decimal;
  /** Credit balance of Member Advances for the flat (ledger). */
  advance: Decimal;
  /** receivables - advance (negative = flat is in credit). */
  net: Decimal;
}

export async function flatLedgerPosition(
  conn: DbOrTx,
  societyId: string,
  flatId: string,
  acc: SystemAccounts,
  asOf?: string
): Promise<FlatPosition> {
  const res = await conn.execute(sql`
    SELECT account_id, COALESCE(SUM(debit), 0)::text AS dr, COALESCE(SUM(credit), 0)::text AS cr
    FROM journal_lines
    WHERE society_id = ${societyId} AND flat_id = ${flatId}
      AND account_id IN (${acc.maintenance_receivable}, ${acc.interest_receivable}, ${acc.member_advances})
      ${asOf ? sql`AND entry_date <= ${asOf}` : sql``}
      AND EXISTS (SELECT 1 FROM journal_entries je WHERE je.society_id = journal_lines.society_id AND je.id = journal_lines.journal_entry_id AND je.status IN ('posted','reversed'))
    GROUP BY account_id`);
  const by = new Map(
    (res.rows as Array<{ account_id: string; dr: string; cr: string }>).map((r) => [
      r.account_id,
      money(r.dr).minus(money(r.cr)),
    ])
  );
  const maintenanceReceivable = by.get(acc.maintenance_receivable) ?? ZERO;
  const interestReceivable = by.get(acc.interest_receivable) ?? ZERO;
  const advance = (by.get(acc.member_advances) ?? ZERO).negated();
  return {
    maintenanceReceivable,
    interestReceivable,
    advance,
    net: maintenanceReceivable.plus(interestReceivable).minus(advance),
  };
}

interface DemandBalanceRow {
  id: string;
  demand_number: string;
  bill_date: string;
  due_date: string;
  principal_amount: string;
  interest_amount: string;
  paid_principal: string;
  paid_interest: string;
}

/** Posted demands of one flat with what is still unpaid on each (oldest first). */
export async function demandBalances(conn: DbOrTx, societyId: string, flatId: string) {
  const res = await conn.execute(sql`
    SELECT d.id, d.demand_number, d.bill_date::text AS bill_date, d.due_date::text AS due_date,
           d.principal_amount::text AS principal_amount, d.interest_amount::text AS interest_amount,
           COALESCE(SUM(a.principal_amount) FILTER (WHERE a.reversed_at IS NULL), 0)::text AS paid_principal,
           COALESCE(SUM(a.interest_amount) FILTER (WHERE a.reversed_at IS NULL), 0)::text AS paid_interest
    FROM maintenance_demands d
    LEFT JOIN payment_allocations a ON a.society_id = d.society_id AND a.demand_id = d.id
    WHERE d.society_id = ${societyId} AND d.flat_id = ${flatId} AND d.status = 'posted'
    GROUP BY d.id
    ORDER BY d.bill_date, d.demand_number`);
  return (res.rows as unknown as DemandBalanceRow[]).map((r) => ({
    id: r.id,
    demandNumber: r.demand_number,
    billDate: r.bill_date,
    dueDate: r.due_date,
    principalDue: money(r.principal_amount).minus(money(r.paid_principal)),
    interestDue: money(r.interest_amount).minus(money(r.paid_interest)),
  }));
}

/** Everything the flat owes, oldest first: opening/un-billed dues, then each unpaid demand. */
export async function flatOpenItems(
  conn: DbOrTx,
  societyId: string,
  flatId: string,
  acc: SystemAccounts
): Promise<OpenItem[]> {
  const [pos, demands] = await Promise.all([
    flatLedgerPosition(conn, societyId, flatId, acc),
    demandBalances(conn, societyId, flatId),
  ]);
  const billedP = demands.reduce((s, d) => s.plus(d.principalDue), ZERO);
  const billedI = demands.reduce((s, d) => s.plus(d.interestDue), ZERO);
  const items: OpenItem[] = [];
  const openingP = pos.maintenanceReceivable.minus(billedP);
  const openingI = pos.interestReceivable.minus(billedI);
  if (openingP.gt(0) || openingI.gt(0)) {
    items.push({
      demandId: null,
      demandNumber: null,
      billDate: null,
      dueDate: null,
      principalDue: openingP.gt(0) ? openingP : ZERO,
      interestDue: openingI.gt(0) ? openingI : ZERO,
    });
  }
  for (const d of demands) {
    if (d.principalDue.gt(0) || d.interestDue.gt(0)) {
      items.push({
        demandId: d.id,
        demandNumber: d.demandNumber,
        billDate: d.billDate,
        dueDate: d.dueDate,
        principalDue: d.principalDue.gt(0) ? d.principalDue : ZERO,
        interestDue: d.interestDue.gt(0) ? d.interestDue : ZERO,
      });
    }
  }
  return items;
}

export interface PlannedAllocation {
  demandId: string | null;
  principal: Decimal;
  interest: Decimal;
}

export interface AllocationPlan {
  allocations: PlannedAllocation[];
  totalPrincipal: Decimal;
  totalInterest: Decimal;
  /** Not needed for any due => Member Advances (credit balance of the flat). */
  leftover: Decimal;
}

function take(item: OpenItem, budget: Decimal): PlannedAllocation | null {
  // Interest is settled before principal (standard arrears practice; keeps interest from compounding).
  const interest = Decimal_min(item.interestDue, budget);
  const principal = Decimal_min(item.principalDue, budget.minus(interest));
  if (interest.lte(0) && principal.lte(0)) return null;
  return { demandId: item.demandId, interest, principal };
}

function Decimal_min(a: Decimal, b: Decimal): Decimal {
  const m = a.lt(b) ? a : b;
  return m.gt(0) ? m : ZERO;
}

function summarise(allocations: PlannedAllocation[], amount: Decimal): AllocationPlan {
  const totalPrincipal = allocations.reduce((s, a) => s.plus(a.principal), ZERO);
  const totalInterest = allocations.reduce((s, a) => s.plus(a.interest), ZERO);
  return { allocations, totalPrincipal, totalInterest, leftover: amount.minus(totalPrincipal).minus(totalInterest) };
}

/** Oldest-first allocation of `amount` across open items. Pure. */
export function planFifo(items: OpenItem[], amount: Decimal): AllocationPlan {
  let budget = amount;
  const out: PlannedAllocation[] = [];
  for (const item of items) {
    if (budget.lte(0)) break;
    const a = take(item, budget);
    if (!a) continue;
    out.push(a);
    budget = budget.minus(a.principal).minus(a.interest);
  }
  return summarise(out, amount);
}

export interface ExplicitAllocationInput {
  /** null = opening / un-billed dues */
  demandId: string | null;
  amount: string | number;
}

/** Staff-chosen allocation (one or more demands). Anything not allocated becomes an advance. */
export function planExplicit(
  items: OpenItem[],
  amount: Decimal,
  requested: ExplicitAllocationInput[]
): AllocationPlan {
  const out: PlannedAllocation[] = [];
  let budget = amount;
  const seen = new Set<string>();
  requested.forEach((r, i) => {
    const key = r.demandId ?? "opening";
    if (seen.has(key)) {
      throw new AccountingError(`Allocation ${i + 1}: the same due is listed twice`, "DUPLICATE_ALLOCATION", 400);
    }
    seen.add(key);
    const want = parseMoney(r.amount, `allocation ${i + 1} amount`);
    if (want.lte(0)) throw new AccountingError(`Allocation ${i + 1}: amount must be > 0`, "INVALID_ALLOCATION", 400);
    const item = items.find((it) => it.demandId === r.demandId);
    if (!item) {
      throw new AccountingError(
        `Allocation ${i + 1}: that due is not outstanding for this flat`,
        "INVALID_ALLOCATION",
        422
      );
    }
    const due = item.principalDue.plus(item.interestDue);
    if (want.gt(due)) {
      throw new AccountingError(
        `Allocation ${i + 1}: ${fmt(want)} is more than the ${fmt(due)} outstanding on it`,
        "OVER_ALLOCATION",
        422
      );
    }
    if (want.gt(budget)) {
      throw new AccountingError("Allocations add up to more than the payment amount", "OVER_ALLOCATION", 422);
    }
    const a = take(item, want)!;
    out.push(a);
    budget = budget.minus(want);
  });
  return summarise(out, amount);
}
