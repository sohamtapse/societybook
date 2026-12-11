import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, gte, lte, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/db";
import { chartOfAccounts, fundTransactions, societyFunds } from "@/db/schema";
import { AccountingError, isUniqueViolation } from "@/lib/accounting/errors";
import { isValidIsoDate } from "@/lib/accounting/dates";
import { fmt, money } from "@/lib/accounting/money";
import { logSocietyAction } from "@/lib/audit";
import { postJournalEntry, reverseJournalEntry, type JournalLineInput } from "@/lib/services/accounting/posting";
import type { DbOrTx } from "@/lib/services/accounting/types";
import { docNumber, getOpenFinancialYear, reserveNumbers, todayIst } from "@/lib/services/collections/common";
import { assertPastOrToday, cleanText, fundBalance, getAccount, lockRows, positiveAmount } from "./common";

export type FundTransaction = typeof fundTransactions.$inferSelect;
export type FundTransactionType = "contribution" | "utilization" | "transfer";
type Fund = typeof societyFunds.$inferSelect;

export const FUND_SERIES = {
  voucher: "FND",
  doc: "FUNDDOC", // voucher_sequences key for fund transaction numbers (never a journal series)
  prefix: "FT",
} as const;

async function loadFund(conn: DbOrTx, societyId: string, fundId: string, label: string): Promise<Fund & { controlAccountId: string }> {
  const [f] = await conn
    .select()
    .from(societyFunds)
    .where(and(eq(societyFunds.societyId, societyId), eq(societyFunds.id, fundId)))
    .limit(1);
  if (!f) throw new AccountingError(`${label} not found in this society`, "FUND_NOT_FOUND", 422);
  if (!f.isActive) throw new AccountingError(`${label} ${f.name} is inactive`, "FUND_INACTIVE", 422);
  if (!f.controlAccountId) {
    throw new AccountingError(`${label} ${f.name} has no control account`, "FUND_NOT_CONFIGURED", 422);
  }
  const acc = await getAccount(conn, societyId, f.controlAccountId);
  if (!acc || !acc.isActive || acc.isGroup || !acc.requiresFund) {
    throw new AccountingError(`${label} ${f.name}: its control account is not an active fund ledger`, "FUND_NOT_CONFIGURED", 422);
  }
  return f as Fund & { controlAccountId: string };
}

/** The non-fund side of a contribution/utilization: any active postable ledger without subledger dimensions. */
async function assertCounterAccount(conn: DbOrTx, societyId: string, accountId: string, fund: Fund) {
  const a = await getAccount(conn, societyId, accountId);
  if (!a) throw new AccountingError("Counter account not found in this society", "ACCOUNT_NOT_FOUND", 422);
  if (a.isGroup || !a.isActive) {
    throw new AccountingError(`Account ${a.code} must be an active, non-group ledger`, "INVALID_ACCOUNT", 422);
  }
  if (a.requiresFlat || a.requiresVendor || a.requiresFund) {
    throw new AccountingError(
      `Account ${a.code} needs a flat/vendor/fund of its own; use the dedicated workflow (or a fund transfer)`,
      "INVALID_ACCOUNT",
      422
    );
  }
  if (a.id === fund.controlAccountId) throw new AccountingError("Counter account cannot be the fund's own ledger", "INVALID_ACCOUNT", 422);
  return a;
}

export interface FundTransactionInput {
  societyId: string;
  userId: string;
  transactionType: FundTransactionType;
  fundId: string;
  amount: string | number;
  transactionDate: string;
  /** contribution: where the money comes from (Bank, Cash, an income ledger…); utilization: what it is spent on / paid from. */
  counterAccountId?: string | null;
  /** transfer only: the destination fund. */
  toFundId?: string | null;
  description: string;
  reference?: string | null;
  idempotencyKey?: string | null;
}

/**
 * Records a fund movement and posts it in one transaction:
 *   contribution  Dr counter (e.g. Bank)          / Cr Fund ledger (fund)
 *   utilization   Dr Fund ledger (fund)           / Cr counter (e.g. Bank or Repairs Expense)
 *   transfer      Dr From-fund ledger (from fund) / Cr To-fund ledger (to fund)
 * Utilizations and transfers cannot take a fund below zero.
 */
export async function recordFundTransaction(input: FundTransactionInput) {
  const amount = positiveAmount(input.amount);
  assertPastOrToday(input.transactionDate, "transactionDate");
  const description = input.description?.trim();
  if (!description) throw new AccountingError("A description is required", "DESCRIPTION_REQUIRED", 400);
  if (!["contribution", "utilization", "transfer"].includes(input.transactionType)) {
    throw new AccountingError("transactionType must be contribution, utilization or transfer", "INVALID_TYPE", 400);
  }
  const isTransfer = input.transactionType === "transfer";
  if (isTransfer && !input.toFundId) throw new AccountingError("Choose the fund to transfer to", "TO_FUND_REQUIRED", 400);
  if (isTransfer && input.counterAccountId) {
    throw new AccountingError("A transfer moves money between two funds; no counter account", "INVALID_TYPE", 400);
  }
  if (!isTransfer && input.toFundId) throw new AccountingError("Only transfers have a destination fund", "INVALID_TYPE", 400);
  if (!isTransfer && !input.counterAccountId) {
    throw new AccountingError("Choose the counter account (e.g. Bank, Cash or an expense ledger)", "ACCOUNT_REQUIRED", 400);
  }
  if (isTransfer && input.toFundId === input.fundId) {
    throw new AccountingError("Choose two different funds", "SAME_FUND", 400);
  }
  const key = cleanText(input.idempotencyKey, 128);

  const run = () =>
    db.transaction(async (tx) => {
      if (key) {
        const [prior] = await tx
          .select()
          .from(fundTransactions)
          .where(and(eq(fundTransactions.societyId, input.societyId), eq(fundTransactions.idempotencyKey, key)))
          .limit(1);
        if (prior) return { transaction: prior, replay: true };
      }
      await lockRows(tx, "society_funds", input.societyId, [input.fundId, ...(input.toFundId ? [input.toFundId] : [])]);
      const fund = await loadFund(tx, input.societyId, input.fundId, isTransfer ? "Source fund" : "Fund");
      const toFund = isTransfer ? await loadFund(tx, input.societyId, input.toFundId!, "Destination fund") : null;
      const counter = !isTransfer ? await assertCounterAccount(tx, input.societyId, input.counterAccountId!, fund) : null;

      if (input.transactionType !== "contribution") {
        const bal = money(await fundBalance(tx, input.societyId, fund.id, fund.controlAccountId));
        if (bal.lt(amount)) {
          throw new AccountingError(
            `Fund ${fund.name} has only ${bal.toFixed(2)} available`,
            "INSUFFICIENT_FUND_BALANCE",
            422
          );
        }
      }

      const fy = await getOpenFinancialYear(tx, input.societyId, input.transactionDate);
      const number = docNumber(FUND_SERIES.prefix, fy.label, await reserveNumbers(tx, input.societyId, fy.id, FUND_SERIES.doc));
      const id = randomUUID();
      const amt = fmt(amount);
      const narration = `${number} · ${description}`.slice(0, 500);
      let lines: JournalLineInput[];
      if (input.transactionType === "contribution") {
        lines = [
          { accountId: counter!.id, debit: amt, narration },
          { accountId: fund.controlAccountId, credit: amt, fundId: fund.id, narration },
        ];
      } else if (input.transactionType === "utilization") {
        lines = [
          { accountId: fund.controlAccountId, debit: amt, fundId: fund.id, narration },
          { accountId: counter!.id, credit: amt, narration },
        ];
      } else {
        lines = [
          { accountId: fund.controlAccountId, debit: amt, fundId: fund.id, narration },
          { accountId: toFund!.controlAccountId, credit: amt, fundId: toFund!.id, narration },
        ];
      }
      const label = { contribution: "Contribution to", utilization: "Utilization of", transfer: "Transfer from" }[
        input.transactionType
      ];
      const posted = await postJournalEntry(
        {
          societyId: input.societyId,
          entryDate: input.transactionDate,
          description: `${label} ${fund.name}${toFund ? " to " + toFund.name : ""} (${number}): ${description}`,
          sourceType: "fund_transaction",
          sourceId: id,
          idempotencyKey: `fund_txn:${id}`,
          voucherSeries: FUND_SERIES.voucher,
          createdByUserId: input.userId,
          lines,
        },
        tx
      );
      const [row] = await tx
        .insert(fundTransactions)
        .values({
          id,
          societyId: input.societyId,
          fundId: fund.id,
          transactionType: input.transactionType,
          amount: amt,
          transactionDate: input.transactionDate,
          description: description.slice(0, 2000),
          financialYearId: fy.id,
          transactionNumber: number,
          counterAccountId: counter?.id ?? null,
          toFundId: toFund?.id ?? null,
          reference: cleanText(input.reference, 64),
          status: "posted",
          journalEntryId: posted.entry.id,
          idempotencyKey: key,
          createdByUserId: input.userId,
        })
        .returning();
      return { transaction: row, replay: false };
    });

  let result;
  try {
    result = await run();
  } catch (e) {
    if (key && isUniqueViolation(e, "fund_transactions_idempotency_uq")) result = await run();
    else throw e;
  }
  if (!result.replay) {
    await logSocietyAction({
      societyId: input.societyId,
      actorType: "staff",
      actorId: input.userId,
      action: `funds.${input.transactionType}`,
      entityType: "fund_transactions",
      entityId: result.transaction.id,
      metadata: { number: result.transaction.transactionNumber, amount: result.transaction.amount, fundId: input.fundId },
    });
  }
  return result;
}

/**
 * Reverses a fund transaction (mirror journal entry). Reversing a contribution or a transfer takes money
 * back out of a fund, which must still hold it.
 */
export async function reverseFundTransaction(input: {
  societyId: string;
  userId: string;
  transactionId: string;
  reason: string;
  reversalDate?: string;
}) {
  const reason = input.reason?.trim();
  if (!reason) throw new AccountingError("A reason is required to reverse a fund transaction", "REASON_REQUIRED", 400);
  const result = await db.transaction(async (tx) => {
    const [t0] = await tx
      .select()
      .from(fundTransactions)
      .where(and(eq(fundTransactions.societyId, input.societyId), eq(fundTransactions.id, input.transactionId)))
      .limit(1);
    if (!t0) throw new AccountingError("Fund transaction not found", "NOT_FOUND", 404);
    await lockRows(tx, "society_funds", input.societyId, [t0.fundId, ...(t0.toFundId ? [t0.toFundId] : [])]);
    await tx.execute(
      sql`SELECT id FROM fund_transactions WHERE society_id = ${input.societyId} AND id = ${t0.id} FOR UPDATE`
    );
    const [t] = await tx
      .select()
      .from(fundTransactions)
      .where(and(eq(fundTransactions.societyId, input.societyId), eq(fundTransactions.id, t0.id)))
      .limit(1);
    if (t.status !== "posted") throw new AccountingError("Fund transaction is already reversed", "INVALID_STATE", 409);

    // the fund that loses money when this is undone
    const losingFundId = t.transactionType === "contribution" ? t.fundId : t.transactionType === "transfer" ? t.toFundId : null;
    if (losingFundId) {
      const [f] = await tx
        .select()
        .from(societyFunds)
        .where(and(eq(societyFunds.societyId, input.societyId), eq(societyFunds.id, losingFundId)))
        .limit(1);
      if (f?.controlAccountId) {
        const bal = money(await fundBalance(tx, input.societyId, f.id, f.controlAccountId));
        if (bal.lt(money(t.amount))) {
          throw new AccountingError(
            `Fund ${f.name} has only ${bal.toFixed(2)}; it has already been used, so this cannot be reversed`,
            "INSUFFICIENT_FUND_BALANCE",
            422
          );
        }
      }
    }
    const date = input.reversalDate ?? todayIst();
    if (!isValidIsoDate(date)) throw new AccountingError("reversalDate must be YYYY-MM-DD", "INVALID_DATE", 400);
    assertPastOrToday(date, "reversalDate");
    const reversal = await reverseJournalEntry(
      { societyId: input.societyId, entryId: t.journalEntryId, reversalDate: date, reason: `Fund transaction reversed: ${reason}`, userId: input.userId },
      tx
    );
    const [row] = await tx
      .update(fundTransactions)
      .set({
        status: "reversed",
        reversalJournalEntryId: reversal.entry.id,
        reversedAt: new Date(),
        reversedByUserId: input.userId,
        reversalReason: reason.slice(0, 1000),
      })
      .where(and(eq(fundTransactions.societyId, input.societyId), eq(fundTransactions.id, t.id)))
      .returning();
    return { transaction: row, reversalEntryId: reversal.entry.id };
  });
  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.userId,
    action: "funds.reverse",
    entityType: "fund_transactions",
    entityId: input.transactionId,
    metadata: { reason, reversalEntryId: result.reversalEntryId },
  });
  return result;
}

// ---------------------------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------------------------

/** All funds with their ledger balance (from posted journal lines on the fund's control account). */
export async function listFundsWithBalances(societyId: string, asOf?: string) {
  if (asOf && !isValidIsoDate(asOf)) throw new AccountingError("asOf must be YYYY-MM-DD", "INVALID_DATE", 400);
  const funds = await db
    .select({ fund: societyFunds, accountCode: chartOfAccounts.code, accountName: chartOfAccounts.name })
    .from(societyFunds)
    .leftJoin(
      chartOfAccounts,
      and(eq(chartOfAccounts.societyId, societyFunds.societyId), eq(chartOfAccounts.id, societyFunds.controlAccountId))
    )
    .where(eq(societyFunds.societyId, societyId))
    .orderBy(asc(societyFunds.name));
  const res = await db.execute(sql`
    SELECT f.id AS fund_id,
           COALESCE(SUM(l.credit), 0) - COALESCE(SUM(l.debit), 0) AS bal,
           COALESCE(SUM(l.credit), 0) AS credits,
           COALESCE(SUM(l.debit), 0) AS debits
    FROM society_funds f
    JOIN journal_lines l ON l.society_id = f.society_id AND l.fund_id = f.id AND l.account_id = f.control_account_id
    JOIN journal_entries e ON e.society_id = l.society_id AND e.id = l.journal_entry_id
    WHERE f.society_id = ${societyId} AND e.status IN ('posted','reversed')
      ${asOf ? sql`AND l.entry_date <= ${asOf}` : sql``}
    GROUP BY f.id`);
  const m = new Map(
    (res.rows as Array<{ fund_id: string; bal: string; credits: string; debits: string }>).map((r) => [r.fund_id, r])
  );
  return funds.map(({ fund, accountCode, accountName }) => {
    const r = m.get(fund.id);
    return {
      ...fund,
      controlAccountCode: accountCode,
      controlAccountName: accountName,
      balance: money(String(r?.bal ?? "0")).toFixed(2),
      totalCredits: money(String(r?.credits ?? "0")).toFixed(2),
      totalDebits: money(String(r?.debits ?? "0")).toFixed(2),
    };
  });
}

export async function listFundTransactions(params: {
  societyId: string;
  fundId?: string;
  transactionType?: string;
  status?: string;
  from?: string;
  to?: string;
  limit?: number;
}) {
  const toFund = alias(societyFunds, "to_fund");
  const where: SQL[] = [eq(fundTransactions.societyId, params.societyId)];
  if (params.fundId) {
    where.push(sql`(${fundTransactions.fundId} = ${params.fundId} OR ${fundTransactions.toFundId} = ${params.fundId})`);
  }
  if (params.transactionType) where.push(eq(fundTransactions.transactionType, params.transactionType));
  if (params.status) where.push(eq(fundTransactions.status, params.status));
  if (params.from) where.push(gte(fundTransactions.transactionDate, params.from));
  if (params.to) where.push(lte(fundTransactions.transactionDate, params.to));
  const rows = await db
    .select({
      t: fundTransactions,
      fundName: societyFunds.name,
      toFundName: toFund.name,
      counterAccountCode: chartOfAccounts.code,
      counterAccountName: chartOfAccounts.name,
    })
    .from(fundTransactions)
    .innerJoin(societyFunds, and(eq(societyFunds.societyId, fundTransactions.societyId), eq(societyFunds.id, fundTransactions.fundId)))
    .leftJoin(toFund, and(eq(toFund.societyId, fundTransactions.societyId), eq(toFund.id, fundTransactions.toFundId)))
    .leftJoin(
      chartOfAccounts,
      and(eq(chartOfAccounts.societyId, fundTransactions.societyId), eq(chartOfAccounts.id, fundTransactions.counterAccountId))
    )
    .where(and(...where))
    .orderBy(desc(fundTransactions.transactionDate), desc(fundTransactions.createdAt))
    .limit(Math.min(Math.max(params.limit ?? 500, 1), 2000));
  return rows.map((r) => ({
    ...r.t,
    fundName: r.fundName,
    toFundName: r.toFundName,
    counterAccountCode: r.counterAccountCode,
    counterAccountName: r.counterAccountName,
  }));
}

/**
 * Fund statement for a period, derived from journal lines (so maintenance-head contributions, bills
 * charged to the fund, fund transactions and opening balances all appear).
 */
export async function fundStatement(params: { societyId: string; fundId: string; from?: string; to: string }) {
  if (!isValidIsoDate(params.to)) throw new AccountingError("to must be YYYY-MM-DD", "INVALID_DATE", 400);
  if (params.from && !isValidIsoDate(params.from)) throw new AccountingError("from must be YYYY-MM-DD", "INVALID_DATE", 400);
  if (params.from && params.from > params.to) throw new AccountingError("from must be on or before to", "INVALID_DATE", 400);
  const [fund] = await db
    .select()
    .from(societyFunds)
    .where(and(eq(societyFunds.societyId, params.societyId), eq(societyFunds.id, params.fundId)))
    .limit(1);
  if (!fund) throw new AccountingError("Fund not found", "NOT_FOUND", 404);
  if (!fund.controlAccountId) throw new AccountingError("Fund has no control account", "FUND_NOT_CONFIGURED", 422);
  const from = params.from ?? "0001-01-01";
  const base = sql`l.society_id = ${params.societyId} AND l.fund_id = ${fund.id} AND l.account_id = ${fund.controlAccountId}
                   AND e.status IN ('posted','reversed')`;
  const op = await db.execute(sql`
    SELECT COALESCE(SUM(l.credit),0) - COALESCE(SUM(l.debit),0) AS bal
    FROM journal_lines l JOIN journal_entries e ON e.society_id = l.society_id AND e.id = l.journal_entry_id
    WHERE ${base} AND l.entry_date < ${from}`);
  const lines = await db.execute(sql`
    SELECT l.entry_date::text AS entry_date, e.voucher_number, e.description, e.source_type, e.source_id, e.status,
           l.narration, l.debit, l.credit
    FROM journal_lines l JOIN journal_entries e ON e.society_id = l.society_id AND e.id = l.journal_entry_id
    WHERE ${base} AND l.entry_date >= ${from} AND l.entry_date <= ${params.to}
    ORDER BY l.entry_date, e.posted_at, l.line_number
    LIMIT 5000`);
  let running = money(String((op.rows[0] as { bal: string }).bal ?? "0"));
  const opening = running.toFixed(2);
  let totalIn = money(0);
  let totalOut = money(0);
  const rows = (lines.rows as Array<Record<string, string>>).map((r) => {
    const credit = money(String(r.credit));
    const debit = money(String(r.debit));
    totalIn = totalIn.plus(credit);
    totalOut = totalOut.plus(debit);
    running = running.plus(credit).minus(debit);
    return {
      date: String(r.entry_date),
      voucherNumber: r.voucher_number,
      description: r.narration || r.description,
      sourceType: r.source_type,
      sourceId: r.source_id,
      entryStatus: r.status,
      inflow: credit.toFixed(2),
      outflow: debit.toFixed(2),
      balance: running.toFixed(2),
    };
  });
  return {
    fund: { id: fund.id, code: fund.code, name: fund.name, fundType: fund.fundType },
    from: params.from ?? null,
    to: params.to,
    openingBalance: opening,
    totalInflow: totalIn.toFixed(2),
    totalOutflow: totalOut.toFixed(2),
    closingBalance: running.toFixed(2),
    lines: rows,
  };
}
