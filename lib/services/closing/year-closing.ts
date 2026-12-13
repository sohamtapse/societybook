import { and, asc, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { accountingPeriods, financialYears, journalEntries, yearClosings } from "@/db/schema";
import { AccountingError } from "@/lib/accounting/errors";
import { addDays, buildFinancialYear } from "@/lib/accounting/dates";
import { fmt, money, sumMoney, ZERO } from "@/lib/accounting/money";
import { logSocietyAction } from "@/lib/audit";
import { getSocietyFySettings, insertFinancialYear } from "@/lib/services/accounting/financial-years";
import { postJournalEntry, reverseJournalEntry, type JournalLineInput } from "@/lib/services/accounting/posting";
import { controlAccountReconciliation, ledgerIntegrityCheck, trialBalance } from "@/lib/services/accounting/reports";
import type { DbOrTx, DbTx } from "@/lib/services/accounting/types";
import { m, type Row } from "@/lib/services/reports/common";
import { incomeAndExpenditure, payablesSchedule, receivablesSchedule } from "@/lib/services/reports/statements";
import { fundSchedule } from "./fund-schedule";

/**
 * Financial year closing.
 *
 * The ledger is cumulative: every report adds up journal lines from the very first entry. So the
 * balance-sheet balances at the end of a year ARE the next year's opening balances, without any
 * further entry. Closing a year therefore:
 *
 *   1. runs the year-end checks (some block closing, some are warnings that must be acknowledged
 *      with a reason),
 *   2. posts the closing entry, dated on the last day of the year: every income and expense ledger
 *      (per flat / vendor / fund, so sub-ledgers stay intact) is brought to nil against General
 *      Reserve / Accumulated Surplus,
 *   3. locks every period of the year and marks the year closed (database triggers keep it so),
 *   4. creates the next financial year if it does not exist (and makes it current if this one was),
 *   5. stores a snapshot of the balance-sheet balances carried forward, against which the next
 *      year's opening balances are verified.
 *
 * Nothing is deleted or reset. Reopening a year (latest closed year only, with a reason) reverses
 * the closing entry, restores the period locks as they were before closing and keeps the closing
 * record, marked reopened, as history.
 */

export type CheckStatus = "pass" | "fail" | "warning" | "info";
export interface ClosingCheck {
  key: string;
  label: string;
  status: CheckStatus;
  message: string;
  details?: unknown;
}

/** Warnings that may be acknowledged (with a reason) to close anyway. */
export const ACKNOWLEDGEABLE = [
  "bank_reconciliation",
  "pending_payments",
  "unapproved_bills",
  "opening_balance_adjustment",
  "fund_balances",
] as const;

const CLOSING_SERIES = "YC";
/** postJournalEntry accepts at most 500 lines; larger closings are split into several entries. */
const LINES_PER_ENTRY = 400;

type FyRow = typeof financialYears.$inferSelect;

async function getFy(conn: DbOrTx, societyId: string, financialYearId: string): Promise<FyRow> {
  const [fy] = await conn
    .select()
    .from(financialYears)
    .where(and(eq(financialYears.societyId, societyId), eq(financialYears.id, financialYearId)))
    .limit(1);
  if (!fy) throw new AccountingError("Financial year not found", "NOT_FOUND", 404);
  return fy;
}

async function rows(conn: DbOrTx, query: ReturnType<typeof sql>): Promise<Row[]> {
  return (await conn.execute(query)).rows as Row[];
}

// ============================================================================ checks

/**
 * Year-end checks for a financial year, all as on its last day. `fail` blocks closing; `warning`
 * must be acknowledged with a reason; `info` is for the record.
 */
export async function runYearEndChecks(societyId: string, financialYearId: string, conn: DbOrTx = db) {
  const fy = await getFy(conn, societyId, financialYearId);
  const end = fy.endDate;
  const start = fy.startDate;
  const checks: ClosingCheck[] = [];

  // ---- the year itself
  if (fy.status === "closed") {
    checks.push({ key: "year_status", label: "Financial year is open", status: "fail", message: `${fy.label} is already closed` });
  }

  // ---- earlier years first
  const earlierOpen = await rows(conn, sql`
    SELECT label FROM financial_years
    WHERE society_id = ${societyId} AND end_date < ${start} AND status <> 'closed' ORDER BY start_date`);
  checks.push(
    earlierOpen.length
      ? {
          key: "earlier_years",
          label: "Earlier years closed",
          status: "fail",
          message: `Close the earlier year(s) first: ${earlierOpen.map((r) => r.label).join(", ")}`,
        }
      : { key: "earlier_years", label: "Earlier years closed", status: "pass", message: "All earlier years are closed" }
  );

  // ---- trial balance and ledger integrity
  const tb = await trialBalance({ societyId, asOf: end, from: start });
  checks.push({
    key: "trial_balance",
    label: "Trial balance agrees",
    status: tb.isBalanced ? "pass" : "fail",
    message: tb.isBalanced
      ? `Debits ${tb.totals.closingDebit} = credits ${tb.totals.closingCredit}`
      : `Debits ${tb.totals.closingDebit} ≠ credits ${tb.totals.closingCredit}`,
    details: tb.totals,
  });
  const integrity = await ledgerIntegrityCheck(societyId);
  checks.push({
    key: "ledger_integrity",
    label: "Every voucher balances",
    status: integrity.ok ? "pass" : "fail",
    message: integrity.ok
      ? "No unbalanced or empty vouchers"
      : `${integrity.unbalancedEntries.length} unbalanced and ${integrity.entriesWithoutLines.length} empty voucher(s)`,
    details: integrity.ok ? undefined : integrity,
  });

  // ---- sub-ledgers (flats, vendors, funds) agree with their control ledgers
  const control = await controlAccountReconciliation({ societyId, asOf: end });
  const off = control.rows.filter((r) => !r.ok);
  checks.push({
    key: "control_accounts",
    label: "Flat, vendor and fund sub-ledgers agree with the ledgers",
    status: off.length ? "fail" : "pass",
    message: off.length
      ? `Differences in ${off.map((r) => `${r.code} ${r.name} (${r.difference})`).join(", ")}`
      : "All control ledgers reconcile",
    details: off.length ? off : undefined,
  });

  // ---- receivables and payables schedules (for the record; differences show in control_accounts)
  const recv = await receivablesSchedule({ societyId, asOf: end });
  const pay = await payablesSchedule({ societyId, asOf: end });
  checks.push({
    key: "receivables",
    label: "Members' outstanding schedule",
    status: recv.reconciled ? "info" : "fail",
    message: recv.reconciled
      ? `Dues ${recv.totals.dues}, advances ${recv.totals.advances} from ${recv.rows.length} flat(s); agrees with the ledger`
      : `Schedule dues ${recv.totals.dues} / advances ${recv.totals.advances} differ from the ledger ${recv.ledgerControl.dues} / ${recv.ledgerControl.advances}`,
    details: { totals: recv.totals, ledgerControl: recv.ledgerControl },
  });
  checks.push({
    key: "payables",
    label: "Vendor payables schedule",
    status: pay.reconciled ? "info" : "fail",
    message: pay.reconciled
      ? `Payable ${pay.totals.payable} to ${pay.rows.length} vendor(s); agrees with the ledger`
      : `Schedule ${pay.totals.payable} differs from the ledger ${pay.ledgerControl}`,
    details: { totals: pay.totals, ledgerControl: pay.ledgerControl },
  });

  // ---- income / expense ledgers can be closed
  const blocked = await rows(conn, sql`
    SELECT a.code, a.name, a.is_group, a.is_active, SUM(l.debit - l.credit) AS net
    FROM journal_lines l
    JOIN journal_entries e ON e.society_id = l.society_id AND e.id = l.journal_entry_id
    JOIN chart_of_accounts a ON a.society_id = l.society_id AND a.id = l.account_id
    WHERE l.society_id = ${societyId} AND e.status IN ('posted','reversed') AND l.entry_date <= ${end}
      AND a.account_type IN ('income','expense') AND (a.is_group OR NOT a.is_active)
    GROUP BY a.code, a.name, a.is_group, a.is_active
    HAVING SUM(l.debit - l.credit) <> 0 ORDER BY a.code`);
  const [reserve] = await rows(conn, sql`
    SELECT code, name, is_active, is_group, account_type FROM chart_of_accounts
    WHERE society_id = ${societyId} AND system_key = 'accumulated_surplus'`);
  const accountProblems = [
    ...blocked.map(
      (r) => `${r.code} ${r.name} has a balance but is ${r.is_group ? "a group" : "inactive"}; ${r.is_group ? "move the balance to a ledger" : "reactivate it"}`
    ),
    ...(!reserve
      ? ["General Reserve / Accumulated Surplus (system ledger) is missing"]
      : !reserve.is_active || reserve.is_group || reserve.account_type !== "equity"
        ? [`${reserve.code} ${reserve.name} must be an active equity ledger`]
        : []),
  ];
  checks.push({
    key: "closing_accounts",
    label: "Income and expense ledgers can be closed",
    status: accountProblems.length ? "fail" : "pass",
    message: accountProblems.length ? accountProblems.join("; ") : `Surplus goes to ${reserve?.code} ${reserve?.name}`,
  });

  // ---- funds
  const funds = await fundSchedule({ societyId, from: start, to: end });
  const fundIssues = funds.funds.filter((f) => f.overdrawn || f.overInvested);
  if (!funds.reconciled) {
    checks.push({
      key: "fund_reconciliation",
      label: "Fund register agrees with the books",
      status: "fail",
      message: [
        funds.registerMismatches.length ? `${funds.registerMismatches.length} fund transaction(s) whose status differs from their voucher` : "",
        funds.crossTaggedLines.length ? `${funds.crossTaggedLines.length} posting(s) tagged to one fund on another fund's ledger` : "",
      ]
        .filter(Boolean)
        .join("; "),
      details: { registerMismatches: funds.registerMismatches, crossTaggedLines: funds.crossTaggedLines },
    });
  } else {
    checks.push({
      key: "fund_reconciliation",
      label: "Fund register agrees with the books",
      status: "pass",
      message: `${funds.funds.length} fund(s), closing balance ${funds.totals.closing}, invested ${funds.totals.invested}`,
    });
  }
  checks.push(
    fundIssues.length
      ? {
          key: "fund_balances",
          label: "Fund balances",
          status: "warning",
          message: fundIssues
            .map((f) => (f.overdrawn ? `${f.name} is overdrawn (${f.closing})` : `${f.name}: invested ${f.invested} exceeds balance ${f.closing}`))
            .join("; "),
          details: fundIssues,
        }
      : { key: "fund_balances", label: "Fund balances", status: "pass", message: "No fund is overdrawn or over-invested" }
  );

  // ---- bank reconciliation as on the year-end date
  const banks = await rows(conn, sql`
    SELECT a.id, a.code, a.name,
      COALESCE((SELECT SUM(l.debit - l.credit) FROM journal_lines l
                JOIN journal_entries e ON e.society_id = l.society_id AND e.id = l.journal_entry_id
               WHERE l.society_id = a.society_id AND l.account_id = a.id
                 AND e.status IN ('posted','reversed') AND l.entry_date <= ${end}), 0) AS balance,
      EXISTS (SELECT 1 FROM journal_lines l WHERE l.society_id = a.society_id AND l.account_id = a.id
                AND l.entry_date BETWEEN ${start} AND ${end}) AS moved,
      EXISTS (SELECT 1 FROM bank_reconciliations r WHERE r.society_id = a.society_id AND r.account_id = a.id
                AND r.status = 'approved' AND r.as_of_date = ${end}) AS reconciled
    FROM chart_of_accounts a
    WHERE a.society_id = ${societyId} AND a.cash_bank_type = 'bank' AND NOT a.is_group
    ORDER BY a.code`);
  const relevant = banks.filter((b) => !m(b.balance).isZero() || b.moved);
  const unreconciled = relevant.filter((b) => !b.reconciled);
  checks.push(
    unreconciled.length
      ? {
          key: "bank_reconciliation",
          label: `Bank accounts reconciled as on ${end}`,
          status: "warning",
          message: `No approved reconciliation as on ${end} for ${unreconciled.map((b) => `${b.code} ${b.name}`).join(", ")}`,
          details: unreconciled.map((b) => ({ accountId: String(b.id), code: String(b.code), name: String(b.name), balance: fmt(m(b.balance)) })),
        }
      : {
          key: "bank_reconciliation",
          label: `Bank accounts reconciled as on ${end}`,
          status: "pass",
          message: relevant.length ? `${relevant.length} bank ledger(s) reconciled` : "No bank ledger has a balance",
        }
  );

  // ---- items still waiting for a decision
  const [pending] = await rows(conn, sql`
    SELECT COUNT(*)::int AS n, COALESCE(SUM(amount), 0) AS amt FROM payments
    WHERE society_id = ${societyId} AND status = 'pending_verification' AND payment_date BETWEEN ${start} AND ${end}`);
  checks.push(
    Number(pending.n)
      ? {
          key: "pending_payments",
          label: "Member payments verified",
          status: "warning",
          message: `${pending.n} payment(s) of ${fmt(m(pending.amt))} dated in the year still await verification; they are not in the books`,
        }
      : { key: "pending_payments", label: "Member payments verified", status: "pass", message: "No payment awaits verification" }
  );
  const [bills] = await rows(conn, sql`
    SELECT COUNT(*)::int AS n, COALESCE(SUM(total_amount), 0) AS amt FROM bills
    WHERE society_id = ${societyId} AND status IN ('draft','pending_approval') AND bill_date BETWEEN ${start} AND ${end}`);
  checks.push(
    Number(bills.n)
      ? {
          key: "unapproved_bills",
          label: "Bills approved",
          status: "warning",
          message: `${bills.n} bill(s) of ${fmt(m(bills.amt))} dated in the year are not approved; they are not in the books`,
        }
      : { key: "unapproved_bills", label: "Bills approved", status: "pass", message: "No bill of the year awaits approval" }
  );
  const [oba] = await rows(conn, sql`
    SELECT COALESCE(SUM(l.debit - l.credit), 0) AS net
    FROM journal_lines l
    JOIN journal_entries e ON e.society_id = l.society_id AND e.id = l.journal_entry_id
    JOIN chart_of_accounts a ON a.society_id = l.society_id AND a.id = l.account_id
    WHERE l.society_id = ${societyId} AND a.system_key = 'opening_balance_adjustment'
      AND e.status IN ('posted','reversed') AND l.entry_date <= ${end}`);
  const obaNet = m(oba?.net);
  checks.push(
    obaNet.isZero()
      ? { key: "opening_balance_adjustment", label: "Opening Balance Adjustment cleared", status: "pass", message: "Nil balance" }
      : {
          key: "opening_balance_adjustment",
          label: "Opening Balance Adjustment cleared",
          status: "warning",
          message: `Opening Balance Adjustment still has ${fmt(obaNet.abs())} ${obaNet.isNegative() ? "Cr" : "Dr"}; the difference was never traced`,
        }
  );

  // ---- next year
  const nextStart = addDays(end, 1);
  const [next] = await rows(conn, sql`
    SELECT id, label, status FROM financial_years WHERE society_id = ${societyId} AND start_date = ${nextStart}`);
  const carried = tb.rows.some(
    (r) => ["asset", "liability", "equity"].includes(r.accountType) && !(money(r.closingDebit).isZero() && money(r.closingCredit).isZero())
  );
  if (next) {
    const [ob] = await rows(conn, sql`
      SELECT COUNT(*)::int AS n FROM journal_entries
      WHERE society_id = ${societyId} AND source_type = 'opening_balance' AND source_id = ${String(next.id)} AND status = 'posted'`);
    if (Number(ob.n) && carried) {
      checks.push({
        key: "next_year_opening",
        label: "Next year's opening balances",
        status: "fail",
        message: `${next.label} already has opening balances entered by hand. Closing carries this year's balances forward, so they would be counted twice: reverse that opening entry first`,
      });
    } else {
      checks.push({
        key: "next_year_opening",
        label: "Next year's opening balances",
        status: "info",
        message: `Balances will be carried forward into ${next.label}`,
      });
    }
  } else {
    checks.push({
      key: "next_year_opening",
      label: "Next year's opening balances",
      status: "info",
      message: "The next financial year will be created and the balances carried forward into it",
    });
  }

  // ---- for the record
  const unlocked = await rows(conn, sql`
    SELECT name FROM accounting_periods WHERE society_id = ${societyId} AND financial_year_id = ${fy.id} AND NOT is_locked
    ORDER BY period_number`);
  checks.push({
    key: "periods",
    label: "Accounting periods",
    status: "info",
    message: unlocked.length ? `${unlocked.length} open period(s) will be locked` : "All periods are already locked",
  });
  const ie = await incomeAndExpenditure({ societyId, from: start, to: end });
  checks.push({
    key: "surplus",
    label: "Result for the year",
    status: "info",
    message: `Income ${ie.income.totals[0]}, expenditure ${ie.expenditure.totals[0]}, ${money(ie.surplus[0]).isNegative() ? "deficit" : "surplus"} ${fmt(money(ie.surplus[0]).abs())} goes to General Reserve`,
    details: { income: ie.income.totals[0], expenditure: ie.expenditure.totals[0], surplus: ie.surplus[0] },
  });
  const [obs] = await rows(conn, sql`
    SELECT COUNT(*)::int AS n FROM audit_observations o
    JOIN audit_sessions s ON s.society_id = o.society_id AND s.id = o.audit_session_id
    WHERE o.society_id = ${societyId} AND s.financial_year_id = ${fy.id} AND o.rectification_status <> 'rectified'`);
  if (Number(obs.n)) {
    checks.push({
      key: "audit_observations",
      label: "Audit observations",
      status: "info",
      message: `${obs.n} audit observation(s) of this year are not rectified yet`,
    });
  }

  const failed = checks.filter((c) => c.status === "fail");
  const warnings = checks.filter((c) => c.status === "warning");
  return {
    financialYear: { id: fy.id, label: fy.label, startDate: fy.startDate, endDate: fy.endDate, status: fy.status, isCurrent: fy.isCurrent },
    checks,
    canClose: failed.length === 0,
    blockingCount: failed.length,
    acknowledgementsRequired: warnings.map((w) => w.key),
  };
}

// ============================================================================ helpers

/** Balance-sheet balances as on a date (all entries counted, closing entries included). */
async function balanceSheetSnapshot(conn: DbOrTx, societyId: string, asOf: string) {
  const accounts = await rows(conn, sql`
    SELECT a.id, a.code, a.name, a.account_type, SUM(l.debit - l.credit) AS net
    FROM journal_lines l
    JOIN journal_entries e ON e.society_id = l.society_id AND e.id = l.journal_entry_id
    JOIN chart_of_accounts a ON a.society_id = l.society_id AND a.id = l.account_id
    WHERE l.society_id = ${societyId} AND e.status IN ('posted','reversed') AND l.entry_date <= ${asOf}
    GROUP BY a.id, a.code, a.name, a.account_type
    HAVING SUM(l.debit - l.credit) <> 0
    ORDER BY a.code`);
  const dims = await rows(conn, sql`
    SELECT l.account_id, a.code, l.flat_id, l.vendor_id, l.fund_id, SUM(l.debit - l.credit) AS net
    FROM journal_lines l
    JOIN journal_entries e ON e.society_id = l.society_id AND e.id = l.journal_entry_id
    JOIN chart_of_accounts a ON a.society_id = l.society_id AND a.id = l.account_id
    WHERE l.society_id = ${societyId} AND e.status IN ('posted','reversed') AND l.entry_date <= ${asOf}
      AND (l.flat_id IS NOT NULL OR l.vendor_id IS NOT NULL OR l.fund_id IS NOT NULL)
      AND a.account_type IN ('asset','liability','equity')
    GROUP BY l.account_id, a.code, l.flat_id, l.vendor_id, l.fund_id
    HAVING SUM(l.debit - l.credit) <> 0
    ORDER BY a.code`);
  const acc = accounts.map((r) => ({
    accountId: String(r.id),
    code: String(r.code),
    name: String(r.name),
    accountType: String(r.account_type),
    /** Debit-positive. */
    balance: fmt(m(r.net)),
  }));
  return {
    asOf,
    accounts: acc,
    dimensions: dims.map((r) => ({
      accountId: String(r.account_id),
      code: String(r.code),
      flatId: (r.flat_id as string | null) ?? null,
      vendorId: (r.vendor_id as string | null) ?? null,
      fundId: (r.fund_id as string | null) ?? null,
      balance: fmt(m(r.net)),
    })),
    totalDebit: fmt(sumMoney(acc.map((a) => money(a.balance)).filter((v) => v.gt(0)))),
    totalCredit: fmt(sumMoney(acc.map((a) => money(a.balance).neg()).filter((v) => v.gt(0)))),
  };
}

type Snapshot = Awaited<ReturnType<typeof balanceSheetSnapshot>>;
interface ClosingSummary {
  income: string;
  expenditure: string;
  surplus: string;
  trialBalance: { debit: string; credit: string };
  closingEntries: Array<{ id: string; voucherNumber: string }>;
  /** Periods that were open before closing: reopening unlocks exactly these again. */
  periodsLockedByClosing: string[];
  nextYearCreated: boolean;
  previousCurrentYearId: string | null;
}

// ============================================================================ close

export async function closeFinancialYear(input: {
  societyId: string;
  financialYearId: string;
  userId: string;
  acknowledgements?: Record<string, string>;
  notes?: string | null;
}) {
  const { societyId, financialYearId, userId } = input;

  const result = await db.transaction(async (tx: DbTx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"fy:" + societyId}, 0))`);
    // Row locks: postings into this year (their trigger reads these rows FOR SHARE) wait until we finish,
    // then see the year closed and are refused. Postings already in flight finish before we get the lock.
    const locked = await rows(tx, sql`
      SELECT id FROM financial_years WHERE society_id = ${societyId} AND id = ${financialYearId} FOR UPDATE`);
    if (!locked.length) throw new AccountingError("Financial year not found", "NOT_FOUND", 404);
    await tx.execute(sql`
      SELECT id FROM accounting_periods WHERE society_id = ${societyId} AND financial_year_id = ${financialYearId} FOR UPDATE`);
    const fy = await getFy(tx, societyId, financialYearId);
    if (fy.status === "closed") throw new AccountingError(`${fy.label} is already closed`, "FY_CLOSED", 409);

    // ---- checks (read through the shared pool: nothing in this year can change while we hold the locks)
    const report = await runYearEndChecks(societyId, financialYearId);
    const failed = report.checks.filter((c) => c.status === "fail");
    if (failed.length) {
      throw new AccountingError(
        `The year cannot be closed yet: ${failed.map((c) => c.message).join(" | ")}`,
        "CHECKS_FAILED",
        422,
        { checks: report.checks }
      );
    }
    const acks: Record<string, string> = {};
    const missing: string[] = [];
    for (const key of report.acknowledgementsRequired) {
      const reason = input.acknowledgements?.[key]?.trim() ?? "";
      if (reason.length < 3) missing.push(key);
      else acks[key] = reason.slice(0, 1000);
    }
    if (missing.length) {
      throw new AccountingError(
        `Give a reason for closing despite: ${missing.join(", ")}`,
        "ACKNOWLEDGEMENT_REQUIRED",
        422,
        { missing, checks: report.checks }
      );
    }

    // ---- closing entry: every income / expense balance (per flat / vendor / fund) to General Reserve
    const reserve = (await rows(tx, sql`
      SELECT id FROM chart_of_accounts WHERE society_id = ${societyId} AND system_key = 'accumulated_surplus'`))[0];
    const balances = await rows(tx, sql`
      SELECT l.account_id, a.code, l.flat_id, l.vendor_id, l.fund_id, SUM(l.debit - l.credit) AS net
      FROM journal_lines l
      JOIN journal_entries e ON e.society_id = l.society_id AND e.id = l.journal_entry_id
      JOIN chart_of_accounts a ON a.society_id = l.society_id AND a.id = l.account_id
      WHERE l.society_id = ${societyId} AND e.status IN ('posted','reversed') AND l.entry_date <= ${fy.endDate}
        AND a.account_type IN ('income','expense')
      GROUP BY l.account_id, a.code, l.flat_id, l.vendor_id, l.fund_id
      HAVING SUM(l.debit - l.credit) <> 0
      ORDER BY a.code, l.flat_id NULLS FIRST, l.vendor_id NULLS FIRST, l.fund_id NULLS FIRST`);
    const [{ n: priorClosings }] = await rows(tx, sql`
      SELECT COUNT(*)::int AS n FROM year_closings WHERE society_id = ${societyId} AND financial_year_id = ${fy.id}`);
    const attempt = Number(priorClosings) + 1;

    const closingEntries: Array<{ id: string; voucherNumber: string }> = [];
    let surplus = ZERO; // credit-positive
    for (let i = 0; i < balances.length; i += LINES_PER_ENTRY) {
      const chunk = balances.slice(i, i + LINES_PER_ENTRY);
      const lines: JournalLineInput[] = chunk.map((b) => {
        const net = m(b.net);
        return {
          accountId: String(b.account_id),
          // bring the ledger to nil: a debit balance is credited, a credit balance debited
          ...(net.gt(0) ? { credit: fmt(net) } : { debit: fmt(net.abs()) }),
          flatId: (b.flat_id as string | null) ?? null,
          vendorId: (b.vendor_id as string | null) ?? null,
          fundId: (b.fund_id as string | null) ?? null,
          narration: `Closed to General Reserve for ${fy.label}`,
        };
      });
      const chunkNet = sumMoney(chunk.map((b) => m(b.net))); // debit-positive: >0 means deficit
      surplus = surplus.minus(chunkNet);
      if (!chunkNet.isZero()) {
        lines.push({
          accountId: String(reserve.id),
          ...(chunkNet.gt(0) ? { debit: fmt(chunkNet) } : { credit: fmt(chunkNet.abs()) }),
          narration: chunkNet.gt(0) ? `Deficit for ${fy.label}` : `Surplus for ${fy.label}`,
        });
      }
      if (lines.length < 2) continue; // a single nil line cannot occur (HAVING <> 0), kept for safety
      const part = Math.floor(i / LINES_PER_ENTRY) + 1;
      const posted = await postJournalEntry(
        {
          societyId,
          entryDate: fy.endDate,
          description: `Year-end closing ${fy.label}: income and expenditure transferred to General Reserve${balances.length > LINES_PER_ENTRY ? ` (part ${part})` : ""}`,
          sourceType: "year_closing",
          sourceId: fy.id,
          idempotencyKey: `yearclose:${fy.id}:${attempt}:${part}`,
          voucherSeries: CLOSING_SERIES,
          createdByUserId: userId,
          lines,
        },
        tx
      );
      closingEntries.push({ id: posted.entry.id, voucherNumber: posted.entry.voucherNumber });
    }

    // ---- lock every period of the year
    const lockedNow = await tx
      .update(accountingPeriods)
      .set({ isLocked: true, lockedAt: new Date(), lockedByUserId: userId })
      .where(
        and(
          eq(accountingPeriods.societyId, societyId),
          eq(accountingPeriods.financialYearId, fy.id),
          eq(accountingPeriods.isLocked, false)
        )
      )
      .returning({ id: accountingPeriods.id });

    // ---- the next year
    const nextStart = addDays(fy.endDate, 1);
    let [next] = await tx
      .select()
      .from(financialYears)
      .where(and(eq(financialYears.societyId, societyId), eq(financialYears.startDate, nextStart)))
      .limit(1);
    let nextYearCreated = false;
    if (!next) {
      const { month, day } = await getSocietyFySettings(tx, societyId);
      const startYear = Number(nextStart.slice(0, 4));
      const spec = buildFinancialYear(startYear, month, day);
      if (spec.startDate !== nextStart) {
        throw new AccountingError(
          `The next financial year would start on ${spec.startDate}, not ${nextStart} (the financial-year start in settings has changed). Create the next year first`,
          "NEXT_YEAR_MISMATCH",
          422
        );
      }
      next = await insertFinancialYear(tx, { societyId, startYear, makeCurrent: false });
      nextYearCreated = true;
    }
    let previousCurrentYearId: string | null = null;
    if (fy.isCurrent) {
      previousCurrentYearId = fy.id;
      await tx
        .update(financialYears)
        .set({ isCurrent: false })
        .where(and(eq(financialYears.societyId, societyId), eq(financialYears.isCurrent, true)));
      await tx
        .update(financialYears)
        .set({ isCurrent: true })
        .where(and(eq(financialYears.societyId, societyId), eq(financialYears.id, next.id)));
    }

    // ---- carried forward balances (after the closing entry)
    const carryForward = await balanceSheetSnapshot(tx, societyId, fy.endDate);
    const surplusInfo = report.checks.find((c) => c.key === "surplus")?.details as
      | { income: string; expenditure: string; surplus: string }
      | undefined;
    const tbInfo = report.checks.find((c) => c.key === "trial_balance")?.details as
      | { closingDebit: string; closingCredit: string }
      | undefined;
    if (surplusInfo && !money(surplusInfo.surplus).equals(surplus)) {
      // the closing entry and the income & expenditure statement must agree to the paisa
      throw new AccountingError(
        `Closing entry surplus ${fmt(surplus)} does not match the income & expenditure surplus ${surplusInfo.surplus}`,
        "CLOSING_MISMATCH",
        500
      );
    }
    const summary: ClosingSummary = {
      income: surplusInfo?.income ?? "0.00",
      expenditure: surplusInfo?.expenditure ?? "0.00",
      surplus: fmt(surplus),
      trialBalance: { debit: tbInfo?.closingDebit ?? "0.00", credit: tbInfo?.closingCredit ?? "0.00" },
      closingEntries,
      periodsLockedByClosing: lockedNow.map((p) => p.id),
      nextYearCreated,
      previousCurrentYearId,
    };

    // ---- close the year (the database refuses this outside year closing)
    await tx.execute(sql`SELECT set_config('app.fy_close', 'on', true)`);
    await tx
      .update(financialYears)
      .set({ status: "closed", isCurrent: false })
      .where(and(eq(financialYears.societyId, societyId), eq(financialYears.id, fy.id)));
    await tx.execute(sql`SELECT set_config('app.fy_close', '', true)`);

    const [closing] = await tx
      .insert(yearClosings)
      .values({
        societyId,
        financialYearId: fy.id,
        closingJournalEntryId: closingEntries[0]?.id ?? null,
        nextFinancialYearId: next.id,
        status: "completed",
        closedByUserId: userId,
        checksJson: report.checks,
        acknowledgementsJson: acks,
        summaryJson: summary,
        carryForwardJson: carryForward,
        notes: input.notes?.trim() ? input.notes.trim().slice(0, 4000) : null,
      })
      .returning();
    return { closing, fy, next, summary };
  });

  await logSocietyAction({
    societyId,
    actorType: "staff",
    actorId: userId,
    action: "accounting.year.close",
    entityType: "financial_years",
    entityId: financialYearId,
    metadata: {
      label: result.fy.label,
      yearClosingId: result.closing.id,
      surplus: result.summary.surplus,
      vouchers: result.summary.closingEntries.map((e) => e.voucherNumber),
      nextYear: result.next.label,
      acknowledged: Object.keys((result.closing.acknowledgementsJson as Record<string, string>) ?? {}),
    },
  });
  return {
    yearClosing: result.closing,
    financialYear: { ...result.fy, status: "closed" },
    nextFinancialYear: { id: result.next.id, label: result.next.label, created: result.summary.nextYearCreated },
    summary: result.summary,
  };
}

// ============================================================================ reopen

/**
 * Reopens the latest closed year: reverses its closing entry (dated the same day, so the year's
 * income and expenditure are back), puts the period locks back as they were before closing and
 * marks the closing record reopened. Later years must not be closed.
 */
export async function reopenFinancialYear(input: {
  societyId: string;
  financialYearId: string;
  userId: string;
  reason: string;
}) {
  const { societyId, financialYearId, userId } = input;
  const reason = input.reason?.trim() ?? "";
  if (reason.length < 3) throw new AccountingError("A reason is required to reopen a year", "REASON_REQUIRED", 400);

  const result = await db.transaction(async (tx: DbTx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"fy:" + societyId}, 0))`);
    const locked = await rows(tx, sql`
      SELECT id FROM financial_years WHERE society_id = ${societyId} AND id = ${financialYearId} FOR UPDATE`);
    if (!locked.length) throw new AccountingError("Financial year not found", "NOT_FOUND", 404);
    const fy = await getFy(tx, societyId, financialYearId);
    if (fy.status !== "closed") throw new AccountingError(`${fy.label} is not closed`, "FY_NOT_CLOSED", 409);

    const later = await rows(tx, sql`
      SELECT label FROM financial_years
      WHERE society_id = ${societyId} AND start_date > ${fy.endDate} AND status = 'closed' ORDER BY start_date DESC`);
    if (later.length) {
      throw new AccountingError(
        `Reopen the later year(s) first: ${later.map((r) => r.label).join(", ")}`,
        "LATER_YEAR_CLOSED",
        409
      );
    }
    const [closing] = await tx
      .select()
      .from(yearClosings)
      .where(
        and(
          eq(yearClosings.societyId, societyId),
          eq(yearClosings.financialYearId, fy.id),
          eq(yearClosings.status, "completed")
        )
      )
      .for("update")
      .limit(1);
    if (!closing) throw new AccountingError("No completed closing found for this year", "NOT_FOUND", 404);
    const summary = (closing.summaryJson ?? {}) as Partial<ClosingSummary>;

    // ---- reopen the year, then open its last period long enough to post the reversal
    await tx.execute(sql`SELECT set_config('app.fy_reopen', 'on', true)`);
    await tx
      .update(financialYears)
      .set({ status: "open" })
      .where(and(eq(financialYears.societyId, societyId), eq(financialYears.id, fy.id)));
    const periods = await tx
      .select()
      .from(accountingPeriods)
      .where(and(eq(accountingPeriods.societyId, societyId), eq(accountingPeriods.financialYearId, fy.id)))
      .orderBy(asc(accountingPeriods.periodNumber));
    const last = periods.find((p) => p.startDate <= fy.endDate && p.endDate >= fy.endDate);
    const reopenSet = new Set(summary.periodsLockedByClosing ?? []);
    if (last && last.isLocked) {
      await tx
        .update(accountingPeriods)
        .set({ isLocked: false, lockedAt: null, lockedByUserId: null })
        .where(and(eq(accountingPeriods.societyId, societyId), eq(accountingPeriods.id, last.id)));
    }

    const entryIds = (summary.closingEntries ?? []).map((e) => e.id);
    if (!entryIds.length && closing.closingJournalEntryId) entryIds.push(closing.closingJournalEntryId);
    const reversals: Array<{ id: string; voucherNumber: string }> = [];
    for (const id of entryIds) {
      const [entry] = await tx
        .select({ status: journalEntries.status })
        .from(journalEntries)
        .where(and(eq(journalEntries.societyId, societyId), eq(journalEntries.id, id)))
        .limit(1);
      if (!entry || entry.status !== "posted") continue;
      const rev = await reverseJournalEntry(
        { societyId, entryId: id, reason: `${fy.label} reopened: ${reason}`.slice(0, 500), userId },
        tx
      );
      reversals.push({ id: rev.entry.id, voucherNumber: rev.entry.voucherNumber });
    }

    // ---- period locks back to how they were before closing
    for (const p of periods) {
      const shouldBeOpen = reopenSet.has(p.id);
      if (p.id === last?.id) {
        if (!shouldBeOpen) {
          await tx
            .update(accountingPeriods)
            .set({ isLocked: true, lockedAt: p.lockedAt ?? new Date(), lockedByUserId: p.lockedByUserId })
            .where(and(eq(accountingPeriods.societyId, societyId), eq(accountingPeriods.id, p.id)));
        }
        continue;
      }
      if (shouldBeOpen && p.isLocked) {
        await tx
          .update(accountingPeriods)
          .set({ isLocked: false, lockedAt: null, lockedByUserId: null })
          .where(and(eq(accountingPeriods.societyId, societyId), eq(accountingPeriods.id, p.id)));
      }
    }
    await tx.execute(sql`SELECT set_config('app.fy_reopen', '', true)`);

    const [updated] = await tx
      .update(yearClosings)
      .set({
        status: "reopened",
        reopenedAt: new Date(),
        reopenedByUserId: userId,
        reopenReason: reason.slice(0, 1000),
        reopenJournalEntryId: reversals[0]?.id ?? null,
      })
      .where(and(eq(yearClosings.societyId, societyId), eq(yearClosings.id, closing.id)))
      .returning();
    return { fy, yearClosing: updated, reversals };
  });

  await logSocietyAction({
    societyId,
    actorType: "staff",
    actorId: userId,
    action: "accounting.year.reopen",
    entityType: "financial_years",
    entityId: financialYearId,
    metadata: {
      label: result.fy.label,
      yearClosingId: result.yearClosing.id,
      reason,
      reversals: result.reversals.map((r) => r.voucherNumber),
    },
  });
  return {
    financialYear: { ...result.fy, status: "open" },
    yearClosing: result.yearClosing,
    reversals: result.reversals,
  };
}

// ============================================================================ queries

/** Every financial year with its closing state (latest closing record, if any). */
export async function listYearClosings(societyId: string) {
  const years = await db
    .select()
    .from(financialYears)
    .where(eq(financialYears.societyId, societyId))
    .orderBy(asc(financialYears.startDate));
  const closings = await db
    .select()
    .from(yearClosings)
    .where(eq(yearClosings.societyId, societyId))
    .orderBy(desc(yearClosings.closedAt));
  return years.map((fy) => {
    const mine = closings.filter((c) => c.financialYearId === fy.id);
    const latest = mine[0] ?? null;
    return {
      id: fy.id,
      label: fy.label,
      startDate: fy.startDate,
      endDate: fy.endDate,
      status: fy.status,
      isCurrent: fy.isCurrent,
      closingCount: mine.length,
      latestClosing: latest
        ? {
            id: latest.id,
            status: latest.status,
            closedAt: latest.closedAt,
            closedByUserId: latest.closedByUserId,
            reopenedAt: latest.reopenedAt,
            reopenReason: latest.reopenReason,
            surplus: (latest.summaryJson as Partial<ClosingSummary> | null)?.surplus ?? null,
          }
        : null,
    };
  });
}

async function userNames(ids: Array<string | null | undefined>) {
  const uniq = [...new Set(ids.filter((x): x is string => !!x))];
  if (!uniq.length) return new Map<string, string>();
  const res = await db.execute(sql`SELECT id, full_name FROM users WHERE id IN (${sql.join(uniq.map((i) => sql`${i}`), sql`, `)})`);
  return new Map((res.rows as Array<{ id: string; full_name: string }>).map((r) => [r.id, r.full_name]));
}

/** One year with its full closing history (checks, acknowledgements, summary, carry-forward). */
export async function getYearClosingDetail(societyId: string, financialYearId: string) {
  const fy = await getFy(db, societyId, financialYearId);
  const history = await db
    .select()
    .from(yearClosings)
    .where(and(eq(yearClosings.societyId, societyId), eq(yearClosings.financialYearId, fy.id)))
    .orderBy(desc(yearClosings.closedAt));
  const names = await userNames(history.flatMap((h) => [h.closedByUserId, h.reopenedByUserId]));
  const next = history[0]?.nextFinancialYearId
    ? await getFy(db, societyId, history[0].nextFinancialYearId).catch(() => null)
    : null;
  return {
    financialYear: fy,
    nextFinancialYear: next ? { id: next.id, label: next.label, status: next.status } : null,
    closings: history.map((h) => ({
      id: h.id,
      status: h.status,
      closedAt: h.closedAt,
      closedBy: h.closedByUserId ? names.get(h.closedByUserId) ?? null : null,
      reopenedAt: h.reopenedAt,
      reopenedBy: h.reopenedByUserId ? names.get(h.reopenedByUserId) ?? null : null,
      reopenReason: h.reopenReason,
      notes: h.notes,
      checks: h.checksJson as ClosingCheck[] | null,
      acknowledgements: h.acknowledgementsJson as Record<string, string> | null,
      summary: h.summaryJson as ClosingSummary | null,
      carryForward: h.carryForwardJson as Snapshot | null,
    })),
  };
}

/**
 * Opening balances of a year = balances at the end of the previous day, straight from the ledger.
 * When the previous year was closed here, they are compared with the balances it carried forward:
 * any difference means the books of the closed year changed afterwards (which the database forbids),
 * so `matchesCarryForward` is the proof that the carry-forward is intact.
 */
export async function openingBalancesFor(societyId: string, financialYearId: string) {
  const fy = await getFy(db, societyId, financialYearId);
  const dayBefore = addDays(fy.startDate, -1);
  const [prev] = await db
    .select()
    .from(financialYears)
    .where(and(eq(financialYears.societyId, societyId), eq(financialYears.endDate, dayBefore)))
    .limit(1);
  const current = await balanceSheetSnapshot(db, societyId, dayBefore);
  let closing: typeof yearClosings.$inferSelect | undefined;
  if (prev) {
    [closing] = await db
      .select()
      .from(yearClosings)
      .where(
        and(
          eq(yearClosings.societyId, societyId),
          eq(yearClosings.financialYearId, prev.id),
          eq(yearClosings.status, "completed")
        )
      )
      .limit(1);
  }
  const snapshot = (closing?.carryForwardJson as Snapshot | undefined) ?? null;
  const snapMap = new Map((snapshot?.accounts ?? []).map((a) => [a.accountId, money(a.balance)]));
  const curMap = new Map(current.accounts.map((a) => [a.accountId, a]));
  const ids = new Set([...snapMap.keys(), ...curMap.keys()]);
  const accounts = [...ids]
    .map((id) => {
      const c = curMap.get(id);
      const s = snapMap.get(id) ?? null;
      const bal = c ? money(c.balance) : ZERO;
      const snapAcc = snapshot?.accounts.find((a) => a.accountId === id);
      return {
        accountId: id,
        code: c?.code ?? snapAcc?.code ?? "",
        name: c?.name ?? snapAcc?.name ?? "",
        accountType: c?.accountType ?? snapAcc?.accountType ?? "",
        debit: bal.gt(0) ? fmt(bal) : "0.00",
        credit: bal.lt(0) ? fmt(bal.abs()) : "0.00",
        carriedForward: s ? fmt(s) : snapshot ? "0.00" : null,
        difference: snapshot ? fmt(bal.minus(s ?? ZERO)) : null,
      };
    })
    .sort((a, b) => a.code.localeCompare(b.code));

  // dimension-level comparison (flats / vendors / funds)
  const key = (d: { accountId: string; flatId: string | null; vendorId: string | null; fundId: string | null }) =>
    `${d.accountId}|${d.flatId ?? ""}|${d.vendorId ?? ""}|${d.fundId ?? ""}`;
  const snapDims = new Map((snapshot?.dimensions ?? []).map((d) => [key(d), money(d.balance)]));
  const curDims = new Map(current.dimensions.map((d) => [key(d), money(d.balance)]));
  const dimDiffs = snapshot
    ? [...new Set([...snapDims.keys(), ...curDims.keys()])].filter(
        (k) => !(snapDims.get(k) ?? ZERO).equals(curDims.get(k) ?? ZERO)
      ).length
    : 0;

  const unclosedIncome = accounts.filter((a) => a.accountType === "income" || a.accountType === "expense");
  const openingEntries = await db
    .select({ id: journalEntries.id, voucherNumber: journalEntries.voucherNumber, status: journalEntries.status })
    .from(journalEntries)
    .where(
      and(
        eq(journalEntries.societyId, societyId),
        eq(journalEntries.sourceType, "opening_balance"),
        eq(journalEntries.sourceId, fy.id)
      )
    );
  return {
    financialYear: { id: fy.id, label: fy.label, startDate: fy.startDate, status: fy.status },
    previousYear: prev ? { id: prev.id, label: prev.label, status: prev.status } : null,
    source: closing ? "carried_forward" : prev ? "previous_year_not_closed" : "first_year",
    asOf: dayBefore,
    accounts,
    totals: {
      debit: fmt(sumMoney(accounts.map((a) => money(a.debit)))),
      credit: fmt(sumMoney(accounts.map((a) => money(a.credit)))),
    },
    /** Present when the previous year is still open: these income / expense balances are not closed yet. */
    unclosedIncomeExpenditure: unclosedIncome.length,
    matchesCarryForward: snapshot
      ? accounts.every((a) => money(a.difference ?? "0").isZero()) && dimDiffs === 0
      : null,
    dimensionDifferences: dimDiffs,
    /** Opening balances entered by hand for this year (first year in the system, or go-live). */
    openingEntries,
  };
}

/** Whether a year's opening balances come from closing the previous year (then they cannot be entered by hand). */
export async function carriedForwardInto(conn: DbOrTx, societyId: string, fy: { startDate: string }) {
  const res = await conn.execute(sql`
    SELECT p.label, yc.carry_forward_json
    FROM financial_years p
    JOIN year_closings yc ON yc.society_id = p.society_id AND yc.financial_year_id = p.id AND yc.status = 'completed'
    WHERE p.society_id = ${societyId} AND p.end_date = ${addDays(fy.startDate, -1)}
    LIMIT 1`);
  const row = res.rows[0] as { label: string; carry_forward_json: Snapshot | null } | undefined;
  if (!row) return null;
  const hasBalances = (row.carry_forward_json?.accounts ?? []).length > 0;
  return hasBalances ? { fromYear: row.label } : null;
}
