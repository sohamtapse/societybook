import { sql } from "drizzle-orm";
import { fmt, money, sumMoney, ZERO } from "@/lib/accounting/money";
import { assertRange, m, q } from "@/lib/services/reports/common";

/**
 * Fund-wise statement (fund schedule) for a period, derived from journal lines:
 *
 *   opening balance  (credit balance of the fund's control ledger, fund dimension, before `from`)
 * + additions        (credits in the period: contributions, transfers in, interest credited …)
 * − utilisations     (debits in the period: spending, transfers out …)
 * = closing balance
 *   invested         (fund-tagged asset ledgers, e.g. Fixed Deposits – Funds, as on `to`)
 *   uninvested       (closing balance − invested)
 *
 * Also reports anything that would make the fund books disagree, used by the year-end checks:
 * - register entries whose journal entry has a different status (posted vs reversed)
 * - fund-tagged postings on a fund control ledger that belongs to another fund
 */
export async function fundSchedule(params: { societyId: string; from: string; to: string }) {
  assertRange(params.from, params.to);
  const { societyId, from, to } = params;

  const rows = await q(sql`
    SELECT f.id, f.code, f.name, f.fund_type, f.is_active, f.control_account_id,
           a.code AS account_code, a.name AS account_name,
           COALESCE(x.opening, 0) AS opening, COALESCE(x.additions, 0) AS additions,
           COALESCE(x.utilisations, 0) AS utilisations,
           COALESCE(inv.invested, 0) AS invested
    FROM society_funds f
    LEFT JOIN chart_of_accounts a ON a.society_id = f.society_id AND a.id = f.control_account_id
    LEFT JOIN (
      SELECT l.fund_id,
        SUM(l.credit - l.debit) FILTER (WHERE l.entry_date < ${from}) AS opening,
        SUM(l.credit) FILTER (WHERE l.entry_date >= ${from}) AS additions,
        SUM(l.debit) FILTER (WHERE l.entry_date >= ${from}) AS utilisations
      FROM journal_lines l
      JOIN journal_entries e ON e.society_id = l.society_id AND e.id = l.journal_entry_id
      JOIN society_funds ff ON ff.society_id = l.society_id AND ff.id = l.fund_id AND ff.control_account_id = l.account_id
      WHERE l.society_id = ${societyId} AND e.status IN ('posted','reversed') AND l.entry_date <= ${to}
      GROUP BY l.fund_id
    ) x ON x.fund_id = f.id
    LEFT JOIN (
      SELECT l.fund_id, SUM(l.debit - l.credit) AS invested
      FROM journal_lines l
      JOIN journal_entries e ON e.society_id = l.society_id AND e.id = l.journal_entry_id
      JOIN chart_of_accounts aa ON aa.society_id = l.society_id AND aa.id = l.account_id
      WHERE l.society_id = ${societyId} AND e.status IN ('posted','reversed') AND l.entry_date <= ${to}
        AND aa.account_type = 'asset' AND l.fund_id IS NOT NULL
      GROUP BY l.fund_id
    ) inv ON inv.fund_id = f.id
    WHERE f.society_id = ${societyId}
    ORDER BY f.name`);

  const funds = rows
    .map((r) => {
      const opening = m(r.opening);
      const additions = m(r.additions);
      const utilisations = m(r.utilisations);
      const closing = opening.plus(additions).minus(utilisations);
      const invested = m(r.invested);
      return {
        fundId: String(r.id),
        code: String(r.code),
        name: String(r.name),
        fundType: String(r.fund_type),
        isActive: Boolean(r.is_active),
        controlAccountCode: (r.account_code as string | null) ?? null,
        controlAccountName: (r.account_name as string | null) ?? null,
        hasControlAccount: r.control_account_id !== null,
        opening: fmt(opening),
        additions: fmt(additions),
        utilisations: fmt(utilisations),
        closing: fmt(closing),
        invested: fmt(invested),
        uninvested: fmt(closing.minus(invested)),
        /** A fund cannot be overdrawn: a debit balance means spending exceeded what it held. */
        overdrawn: closing.isNegative(),
        /** More invested than the fund holds. */
        overInvested: invested.gt(closing.isNegative() ? ZERO : closing),
      };
    })
    .filter(
      (f) =>
        f.isActive ||
        !(money(f.opening).isZero() && money(f.additions).isZero() && money(f.utilisations).isZero() && money(f.invested).isZero())
    );

  // Register vs books: a fund transaction marked posted must have a posted entry, a reversed one a reversed entry.
  const registerMismatches = await q(sql`
    SELECT ft.id, ft.transaction_number, ft.status, e.status AS entry_status, e.voucher_number
    FROM fund_transactions ft
    JOIN journal_entries e ON e.society_id = ft.society_id AND e.id = ft.journal_entry_id
    WHERE ft.society_id = ${societyId} AND ft.transaction_date <= ${to}
      AND ((ft.status = 'posted' AND e.status <> 'posted') OR (ft.status = 'reversed' AND e.status <> 'reversed'))`);

  // A line tagged with fund A on the control ledger of fund B (possible only through a manual entry).
  const crossTagged = await q(sql`
    SELECT e.voucher_number, l.entry_date::text AS entry_date, f.name AS tagged_fund, owner.name AS ledger_fund
    FROM journal_lines l
    JOIN journal_entries e ON e.society_id = l.society_id AND e.id = l.journal_entry_id
    JOIN society_funds f ON f.society_id = l.society_id AND f.id = l.fund_id
    JOIN society_funds owner ON owner.society_id = l.society_id AND owner.control_account_id = l.account_id
    WHERE l.society_id = ${societyId} AND e.status IN ('posted','reversed') AND l.entry_date <= ${to}
      AND owner.id <> f.id
    ORDER BY l.entry_date LIMIT 100`);

  const total = (k: "opening" | "additions" | "utilisations" | "closing" | "invested" | "uninvested") =>
    fmt(sumMoney(funds.map((f) => money(f[k]))));
  return {
    from,
    to,
    funds,
    totals: {
      opening: total("opening"),
      additions: total("additions"),
      utilisations: total("utilisations"),
      closing: total("closing"),
      invested: total("invested"),
      uninvested: total("uninvested"),
    },
    registerMismatches: registerMismatches.map((r) => ({
      transactionId: String(r.id),
      transactionNumber: (r.transaction_number as string | null) ?? null,
      registerStatus: String(r.status),
      entryStatus: String(r.entry_status),
      voucherNumber: String(r.voucher_number),
    })),
    crossTaggedLines: crossTagged.map((r) => ({
      voucherNumber: String(r.voucher_number),
      date: String(r.entry_date),
      taggedFund: String(r.tagged_fund),
      ledgerOfFund: String(r.ledger_fund),
    })),
    reconciled: registerMismatches.length === 0 && crossTagged.length === 0,
  };
}
