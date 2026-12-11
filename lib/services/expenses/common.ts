import { and, eq, inArray, sql } from "drizzle-orm";
import { chartOfAccounts, societySettings } from "@/db/schema";
import { AccountingError } from "@/lib/accounting/errors";
import { money, parseMoney } from "@/lib/accounting/money";
import { isValidIsoDate } from "@/lib/accounting/dates";
import { todayIst } from "@/lib/services/collections/common";
import type { DbOrTx, DbTx } from "@/lib/services/accounting/types";

export type Account = typeof chartOfAccounts.$inferSelect;

export const PAYMENT_MODES = ["cash", "bank_transfer", "cheque", "upi"] as const;
export type ExpensePaymentMode = (typeof PAYMENT_MODES)[number];

/** Upper bound for one bill / payment / fund transaction (guards typos like extra zeros). */
export const MAX_DOCUMENT_AMOUNT = money("100000000.00");

/** Parses a money value that must be > 0 and within MAX_DOCUMENT_AMOUNT. */
export function positiveAmount(v: string | number, field = "amount") {
  const amt = parseMoney(v, field);
  if (amt.lte(0)) throw new AccountingError(`${field} must be greater than zero`, "INVALID_AMOUNT", 400);
  if (amt.gt(MAX_DOCUMENT_AMOUNT)) throw new AccountingError(`${field} is too large`, "INVALID_AMOUNT", 400);
  return amt;
}

/** Parses a money value that must be >= 0 and within MAX_DOCUMENT_AMOUNT. */
export function nonNegativeAmount(v: string | number, field = "amount") {
  const amt = parseMoney(v, field);
  if (amt.isNegative()) throw new AccountingError(`${field} cannot be negative`, "INVALID_AMOUNT", 400);
  if (amt.gt(MAX_DOCUMENT_AMOUNT)) throw new AccountingError(`${field} is too large`, "INVALID_AMOUNT", 400);
  return amt;
}

/** A transaction date: valid YYYY-MM-DD and not in the future (India time). */
export function assertPastOrToday(date: string, field: string) {
  if (!isValidIsoDate(date)) throw new AccountingError(`${field} must be a valid YYYY-MM-DD date`, "INVALID_DATE", 400);
  if (date > todayIst()) throw new AccountingError(`${field} cannot be in the future`, "INVALID_DATE", 400);
}

export const EXPENSE_SYSTEM_KEYS = ["cash", "bank", "sundry_creditors"] as const;
export type ExpenseSystemAccounts = Record<(typeof EXPENSE_SYSTEM_KEYS)[number], string>;

/** Cash, Bank and Sundry Creditors (seeded by the accounting setup). */
export async function getExpenseSystemAccounts(conn: DbOrTx, societyId: string): Promise<ExpenseSystemAccounts> {
  const rows = await conn
    .select({ id: chartOfAccounts.id, key: chartOfAccounts.systemKey, isActive: chartOfAccounts.isActive })
    .from(chartOfAccounts)
    .where(
      and(eq(chartOfAccounts.societyId, societyId), inArray(chartOfAccounts.systemKey, [...EXPENSE_SYSTEM_KEYS]))
    );
  const map = new Map(rows.map((r) => [r.key, r.id]));
  const missing = EXPENSE_SYSTEM_KEYS.filter((k) => !map.get(k));
  if (missing.length) {
    throw new AccountingError(
      `Accounting is not set up for this society (missing system accounts: ${missing.join(", ")}). ` +
        "Initialise accounting first",
      "ACCOUNTING_NOT_SET_UP",
      422
    );
  }
  return Object.fromEntries(EXPENSE_SYSTEM_KEYS.map((k) => [k, map.get(k)!])) as ExpenseSystemAccounts;
}

export async function getAccount(conn: DbOrTx, societyId: string, accountId: string): Promise<Account | null> {
  const [a] = await conn
    .select()
    .from(chartOfAccounts)
    .where(and(eq(chartOfAccounts.societyId, societyId), eq(chartOfAccounts.id, accountId)))
    .limit(1);
  return a ?? null;
}

/**
 * The cash/bank ledger money is paid from. Defaults to Cash in Hand for cash, Bank Account otherwise.
 * A chosen account must be an active, postable asset ledger with no subledger dimension.
 */
export async function resolvePaidFromAccount(
  conn: DbOrTx,
  societyId: string,
  mode: ExpensePaymentMode,
  sys: ExpenseSystemAccounts,
  requested?: string | null
): Promise<string> {
  if (!requested) return mode === "cash" ? sys.cash : sys.bank;
  const a = await getAccount(conn, societyId, requested);
  if (!a || a.accountType !== "asset" || a.isGroup || !a.isActive || a.requiresFlat || a.requiresVendor || a.requiresFund) {
    throw new AccountingError(
      "Paid-from account must be an active cash/bank asset ledger of this society",
      "INVALID_PAID_FROM_ACCOUNT",
      422
    );
  }
  return a.id;
}

export async function isMakerCheckerOn(conn: DbOrTx, societyId: string): Promise<boolean> {
  const [s] = await conn
    .select({ on: societySettings.expenseMakerChecker })
    .from(societySettings)
    .where(eq(societySettings.societyId, societyId))
    .limit(1);
  return s?.on ?? false;
}

/** Row-locks rows of `table` (ids sorted => consistent lock order, no deadlocks). */
export async function lockRows(tx: DbTx, table: "vendors" | "society_funds" | "bills", societyId: string, ids: string[]) {
  const uniq = [...new Set(ids)].sort();
  if (uniq.length === 0) return;
  await tx.execute(
    sql`SELECT id FROM ${sql.raw(table)} WHERE society_id = ${societyId} AND id IN (${sql.join(
      uniq.map((i) => sql`${i}`),
      sql`, `
    )}) ORDER BY id FOR UPDATE`
  );
}

/**
 * The ledger a bill debits ("expense category"). Allowed:
 *  - an expense ledger, or an asset ledger (capital purchase / prepaid), or
 *  - a fund ledger (requires_fund) — the cost is charged to that fund; `fundId` is then required, and
 *    for a fund's own control account it must be that fund.
 * Never a group, inactive, income, flat- or vendor-controlled ledger.
 */
export async function assertDebitAccount(
  conn: DbOrTx,
  societyId: string,
  accountId: string,
  fundId?: string | null
): Promise<{ account: Account; fundId: string | null; fundControl: boolean }> {
  const a = await getAccount(conn, societyId, accountId);
  if (!a) throw new AccountingError("Expense account not found in this society", "ACCOUNT_NOT_FOUND", 422);
  if (a.isGroup || !a.isActive) {
    throw new AccountingError(`Account ${a.code} must be an active, non-group ledger`, "INVALID_ACCOUNT", 422);
  }
  if (a.requiresFlat || a.requiresVendor) {
    throw new AccountingError(
      `Account ${a.code} is a member/vendor control account and cannot be used as an expense head`,
      "INVALID_ACCOUNT",
      422
    );
  }
  if (!a.requiresFund) {
    if (a.accountType !== "expense" && a.accountType !== "asset") {
      throw new AccountingError(
        `Account ${a.code} must be an expense or asset ledger (or a fund ledger)`,
        "INVALID_ACCOUNT",
        422
      );
    }
    if (fundId) {
      throw new AccountingError(
        `A fund can only be chosen when the account is a fund ledger; ${a.code} is not`,
        "FUND_NOT_ALLOWED",
        422
      );
    }
    return { account: a, fundId: null, fundControl: false };
  }
  if (!fundId) {
    throw new AccountingError(`Account ${a.code} is a fund ledger: choose the fund`, "FUND_REQUIRED", 422);
  }
  const res = await conn.execute(
    sql`SELECT id, is_active, control_account_id FROM society_funds WHERE society_id = ${societyId} AND id = ${fundId}`
  );
  const fund = res.rows[0] as { id: string; is_active: boolean; control_account_id: string | null } | undefined;
  if (!fund) throw new AccountingError("Fund not found in this society", "FUND_NOT_FOUND", 422);
  if (!fund.is_active) throw new AccountingError("Fund is inactive", "FUND_INACTIVE", 422);
  const isLiabilityLike = a.accountType === "liability" || a.accountType === "equity";
  if (isLiabilityLike && fund.control_account_id !== a.id) {
    throw new AccountingError(
      `Account ${a.code} is not the control account of the chosen fund`,
      "FUND_ACCOUNT_MISMATCH",
      422
    );
  }
  return { account: a, fundId: fund.id, fundControl: isLiabilityLike };
}

/**
 * Balance of a fund on its control account (credit − debit), from posted journal lines only.
 * Reversed entries and their reversals both count, so they cancel out.
 */
export async function fundBalance(
  conn: DbOrTx,
  societyId: string,
  fundId: string,
  controlAccountId: string,
  asOf?: string
): Promise<string> {
  const res = await conn.execute(sql`
    SELECT COALESCE(SUM(l.credit), 0) - COALESCE(SUM(l.debit), 0) AS bal
    FROM journal_lines l
    JOIN journal_entries e ON e.society_id = l.society_id AND e.id = l.journal_entry_id
    WHERE l.society_id = ${societyId} AND l.fund_id = ${fundId} AND l.account_id = ${controlAccountId}
      AND e.status IN ('posted','reversed')
      ${asOf ? sql`AND l.entry_date <= ${asOf}` : sql``}`);
  return money(String((res.rows[0] as { bal: string | number }).bal ?? "0")).toFixed(2);
}

export function cleanText(v: string | null | undefined, max: number): string | null {
  const t = v?.trim();
  return t ? t.slice(0, max) : null;
}
