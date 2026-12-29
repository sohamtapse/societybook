import { sql, type SQL } from "drizzle-orm";
import type Decimal from "decimal.js";
import { ZERO } from "@/lib/accounting/money";
import { COUNTED, excludeClosingFrom, m, q } from "./common";

/**
 * Residential vs commercial split of ledger amounts, for the statements. Read-only.
 *
 * - Income: a billing journal credits each income ledger in one line for all the units of the run,
 *   so the split comes from the bill lines themselves (maintenance_demand_items, plus each bill's
 *   interest and late penalties), counted on the date of the journal entry that moved them: + when billed, − when the
 *   bill was cancelled, and the opposite again for an entry that reversed either. Whatever else is in
 *   a ledger (manual journals, receipts booked straight to income, ...) is left for the caller to
 *   show as "other".
 * - Balances (member dues, advances): from the flat dimension on journal lines, by each unit's
 *   current usage.
 *
 * A bill counts as commercial when it was billed for a commercial unit (maintenance_demands.unit_usage);
 * bills issued before that was recorded use the unit's current flat_type.
 */

export type Usage = "residential" | "commercial";
export interface UsageAmounts {
  residential: Decimal;
  commercial: Decimal;
}
/** accountId -> amounts (credit-positive for income, debit-positive for balances). */
export type UsageSplit = Map<string, UsageAmounts>;

const usageOf = (expr: SQL) =>
  sql`CASE WHEN ${expr} = 'commercial' THEN 'commercial' ELSE 'residential' END`;

function toSplit(rows: Array<Record<string, unknown>>, valueKey: string): UsageSplit {
  const out: UsageSplit = new Map();
  for (const r of rows) {
    const id = String(r.account_id);
    const cur = out.get(id) ?? { residential: ZERO, commercial: ZERO };
    const v = m(r[valueKey]);
    if (r.usage === "commercial") cur.commercial = cur.commercial.plus(v);
    else cur.residential = cur.residential.plus(v);
    out.set(id, cur);
  }
  return out;
}

/** Billed income (credit-positive) per ledger and usage, for journal entries dated from..to. */
export async function billedIncomeByUsage(societyId: string, from: string, to: string): Promise<UsageSplit> {
  const usage = usageOf(sql`COALESCE(d.unit_usage, f.flat_type)`);
  const rows = await q(sql`
    WITH lines AS (
      SELECT d.journal_entry_id AS bill_entry, d.cancellation_journal_entry_id AS cancel_entry,
             COALESCE(i.account_id, h.income_account_id) AS account_id, ${usage} AS usage, i.amount
      FROM maintenance_demand_items i
      JOIN maintenance_demands d ON d.society_id = i.society_id AND d.id = i.demand_id
      JOIN maintenance_heads h ON h.society_id = i.society_id AND h.id = i.head_id
      JOIN flats f ON f.society_id = d.society_id AND f.id = d.flat_id
      WHERE i.society_id = ${societyId} AND d.bill_date <= ${to}
      UNION ALL
      SELECT d.journal_entry_id, d.cancellation_journal_entry_id, a.id, ${usage}, d.interest_amount - d.penalty_amount
      FROM maintenance_demands d
      JOIN flats f ON f.society_id = d.society_id AND f.id = d.flat_id
      JOIN chart_of_accounts a ON a.society_id = d.society_id AND a.system_key = 'interest_income'
      WHERE d.society_id = ${societyId} AND d.bill_date <= ${to} AND d.interest_amount <> d.penalty_amount
      UNION ALL
      -- late penalties: added by their own entry, taken back when removed or when the bill is cancelled
      SELECT p.journal_entry_id, COALESCE(p.waiver_journal_entry_id, d.cancellation_journal_entry_id), a.id, ${usage}, p.amount
      FROM maintenance_late_penalties p
      JOIN maintenance_demands d ON d.society_id = p.society_id AND d.id = p.demand_id
      JOIN flats f ON f.society_id = d.society_id AND f.id = d.flat_id
      JOIN chart_of_accounts a ON a.society_id = d.society_id AND a.system_key = 'interest_income'
      WHERE p.society_id = ${societyId} AND p.charged_on <= ${to}
    ),
    moves AS (
      SELECT account_id, usage, amount AS amt, bill_entry AS entry_id FROM lines WHERE bill_entry IS NOT NULL
      UNION ALL
      SELECT account_id, usage, -amount, cancel_entry FROM lines WHERE cancel_entry IS NOT NULL
    ),
    all_moves AS (
      SELECT account_id, usage, amt, entry_id FROM moves
      UNION ALL
      SELECT mv.account_id, mv.usage, -mv.amt, r.id
      FROM moves mv JOIN journal_entries r ON r.society_id = ${societyId} AND r.reversed_entry_id = mv.entry_id
    )
    SELECT x.account_id, x.usage, SUM(x.amt) AS amt
    FROM all_moves x JOIN journal_entries e ON e.society_id = ${societyId} AND e.id = x.entry_id
    WHERE e.status IN ${COUNTED} AND e.entry_date >= ${from} AND e.entry_date <= ${to}
    GROUP BY x.account_id, x.usage`);
  return toSplit(rows, "amt");
}

/**
 * Net debit per ledger and usage of the unit, from journal lines that carry a flat, as on `asOf`
 * (year-end closing entries from `closingCutoff` on left out, as in the balance sheet).
 */
export async function flatBalancesByUsage(societyId: string, asOf: string, closingCutoff: string): Promise<UsageSplit> {
  const rows = await q(sql`
    SELECT l.account_id, ${usageOf(sql`f.flat_type`)} AS usage, SUM(l.debit - l.credit) AS net
    FROM journal_lines l
    JOIN journal_entries e ON e.society_id = l.society_id AND e.id = l.journal_entry_id
    JOIN flats f ON f.society_id = l.society_id AND f.id = l.flat_id
    WHERE l.society_id = ${societyId} AND l.flat_id IS NOT NULL AND e.status IN ${COUNTED}
      AND l.entry_date <= ${asOf} AND ${excludeClosingFrom(sql`e`, closingCutoff)}
    GROUP BY l.account_id, 2`);
  return toSplit(rows, "net");
}

/** True when any ledger in any column has a commercial amount (else a split says nothing). */
export function hasCommercial(splits: UsageSplit[]) {
  return splits.some((s) => [...s.values()].some((v) => !v.commercial.isZero()));
}
