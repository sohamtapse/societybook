import { sql } from "drizzle-orm";
import { db } from "@/db";
import { bankReconciliations } from "@/db/schema";
import { AccountingError } from "@/lib/accounting/errors";
import { fmt, money, sumMoney, ZERO } from "@/lib/accounting/money";
import { logSocietyAction } from "@/lib/audit";
import { todayIst } from "@/lib/services/collections/common";
import type { DbOrTx } from "@/lib/services/accounting/types";
import { entryReference } from "@/lib/services/reports/common";
import { getBankLedger, lockBankLedger, refreshRowStatuses } from "./common";

/**
 * Bank reconciliation statement for one bank ledger as of a date:
 *
 *   balance as per books
 *   − deposits recorded in books, not yet credited by the bank      (book debits not cleared)
 *   + payments recorded in books, not yet debited by the bank       (book credits not cleared)
 *   + bank credits not recorded in books                            (statement credits not matched)
 *   − bank debits not recorded in books                             (statement debits not matched)
 *   = adjusted balance, which must equal the balance as per the bank statement.
 *
 * "Cleared as of D" means matched to a statement row dated on or before D (or cleared at the
 * starting point). Matched pairs straddling D therefore appear as reconciling items, as they should.
 */

type Row = Record<string, unknown>;
const rowsOf = (r: { rows: unknown[] }) => r.rows as Row[];
const m = (v: unknown) => money(String(v ?? "0"));

const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));

export interface ReconItem {
  kind: "book" | "bank";
  id: string;
  date: string;
  description: string;
  reference: string | null;
  voucherNumber?: string | null;
  entryId?: string;
  amount: string;
  /** For book items: matched to a statement row dated after the as-of date (cleared later). */
  clearedOn?: string | null;
  ignoreReason?: string | null;
  matchStatus?: string;
}

/** Statement balance at the end of `asOf`, from an active import covering that date. */
export async function statementBalanceAsOf(conn: DbOrTx, societyId: string, accountId: string, asOf: string) {
  const imp = rowsOf(
    await conn.execute(sql`
      SELECT id, opening_balance, statement_from_date::text AS f, statement_to_date::text AS t
      FROM bank_statement_imports
      WHERE society_id = ${societyId} AND account_id = ${accountId} AND status = 'active'
        AND statement_from_date <= ${asOf} AND statement_to_date >= ${asOf}
      LIMIT 1`)
  )[0];
  if (!imp || imp.opening_balance === null) return null;
  const mv = rowsOf(
    await conn.execute(sql`
      SELECT COALESCE(SUM(credit - debit), 0) AS net FROM bank_statement_transactions
      WHERE society_id = ${societyId} AND import_id = ${String(imp.id)} AND transaction_date <= ${asOf}`)
  )[0];
  return { balance: fmt(m(imp.opening_balance).plus(m(mv.net))), importId: String(imp.id) };
}

export async function computeReconciliation(
  input: { societyId: string; accountId: string; asOf: string; statementBalance?: string | null },
  conn: DbOrTx = db
) {
  if (!isDate(input.asOf)) throw new AccountingError("Invalid as-of date", "INVALID_DATE", 400);
  const ledger = await getBankLedger(conn, input.societyId, input.accountId);
  const { societyId, accountId, asOf } = input;

  const book = rowsOf(
    await conn.execute(sql`
      SELECT COALESCE(SUM(l.debit - l.credit), 0) AS bal FROM journal_lines l
      JOIN journal_entries e ON e.society_id = l.society_id AND e.id = l.journal_entry_id
      WHERE l.society_id = ${societyId} AND l.account_id = ${accountId}
        AND e.status IN ('posted','reversed') AND l.entry_date <= ${asOf}`)
  )[0];
  const bookBalance = m(book.bal);

  // Book lines up to asOf not cleared by a statement row dated <= asOf (or at the starting point).
  const openBook = rowsOf(
    await conn.execute(sql`
      SELECT l.id, l.journal_entry_id, l.entry_date::text AS d, l.debit, l.credit, l.narration,
             e.voucher_number, e.description, e.reversed_entry_id, ref.reference,
             (SELECT MIN(t.transaction_date)::text FROM bank_statement_matches mm
                JOIN bank_statement_transactions t ON t.society_id = mm.society_id AND t.id = mm.statement_transaction_id
               WHERE mm.society_id = l.society_id AND mm.journal_line_id = l.id
                 AND mm.status = 'confirmed' AND mm.removed_at IS NULL) AS cleared_on
      FROM journal_lines l
      JOIN journal_entries e ON e.society_id = l.society_id AND e.id = l.journal_entry_id
      LEFT JOIN LATERAL (${entryReference(sql`e`)}) ref ON true
      WHERE l.society_id = ${societyId} AND l.account_id = ${accountId}
        AND e.status IN ('posted','reversed') AND l.entry_date <= ${asOf}
        AND NOT EXISTS (
          SELECT 1 FROM bank_statement_matches mm
          LEFT JOIN bank_statement_transactions t ON t.society_id = mm.society_id AND t.id = mm.statement_transaction_id
          WHERE mm.society_id = l.society_id AND mm.journal_line_id = l.id
            AND mm.status = 'confirmed' AND mm.removed_at IS NULL
            AND COALESCE(t.transaction_date, mm.cleared_on) <= ${asOf})
      ORDER BY l.entry_date, e.voucher_number`)
  );

  // An entry and its reversal, both open, cancel out: leave both off the statement.
  const byEntry = new Map<string, Row[]>();
  for (const l of openBook) byEntry.set(String(l.journal_entry_id), [...(byEntry.get(String(l.journal_entry_id)) ?? []), l]);
  const hidden = new Set<string>();
  for (const l of openBook) {
    if (!l.reversed_entry_id || hidden.has(String(l.id))) continue;
    const orig = (byEntry.get(String(l.reversed_entry_id)) ?? []).find(
      (o) => !hidden.has(String(o.id)) && m(o.debit).equals(m(l.credit)) && m(o.credit).equals(m(l.debit))
    );
    if (orig) {
      hidden.add(String(l.id));
      hidden.add(String(orig.id));
    }
  }
  const toBookItem = (l: Row): ReconItem => ({
    kind: "book",
    id: String(l.id),
    entryId: String(l.journal_entry_id),
    date: String(l.d),
    voucherNumber: (l.voucher_number as string | null) ?? null,
    description: [l.description, l.narration].filter(Boolean).join(" — "),
    reference: (l.reference as string | null) ?? null,
    amount: fmt(m(l.debit).plus(m(l.credit))),
    clearedOn: (l.cleared_on as string | null) ?? null,
  });
  const visible = openBook.filter((l) => !hidden.has(String(l.id)));
  const depositsInTransit = visible.filter((l) => m(l.debit).gt(0)).map(toBookItem);
  const unpresentedPayments = visible.filter((l) => m(l.credit).gt(0)).map(toBookItem);

  // Statement rows up to asOf not explained by book lines dated <= asOf.
  const bankRows = rowsOf(
    await conn.execute(sql`
      SELECT t.id, t.transaction_date::text AS d, t.description, t.reference_number, t.debit, t.credit,
             t.match_status, t.ignore_reason
      FROM bank_statement_transactions t
      JOIN bank_statement_imports i ON i.society_id = t.society_id AND i.id = t.import_id
      WHERE t.society_id = ${societyId} AND t.account_id = ${accountId} AND i.status = 'active'
        AND t.transaction_date <= ${asOf}
        AND NOT EXISTS (
          SELECT 1 FROM bank_statement_matches mm WHERE mm.society_id = t.society_id
            AND mm.statement_transaction_id = t.id AND mm.status = 'confirmed' AND mm.removed_at IS NULL)
      UNION ALL
      -- matched, but only to book lines dated after asOf
      SELECT t.id, t.transaction_date::text, t.description, t.reference_number, t.debit, t.credit,
             'matched_later', NULL
      FROM bank_statement_transactions t
      JOIN bank_statement_imports i ON i.society_id = t.society_id AND i.id = t.import_id
      WHERE t.society_id = ${societyId} AND t.account_id = ${accountId} AND i.status = 'active'
        AND t.transaction_date <= ${asOf} AND t.match_status = 'matched'
        AND NOT EXISTS (
          SELECT 1 FROM bank_statement_matches mm JOIN journal_lines jl ON jl.society_id = mm.society_id AND jl.id = mm.journal_line_id
          WHERE mm.society_id = t.society_id AND mm.statement_transaction_id = t.id
            AND mm.status = 'confirmed' AND mm.removed_at IS NULL AND jl.entry_date <= ${asOf})
      ORDER BY 2, 1`)
  );
  const toBankItem = (r: Row): ReconItem => ({
    kind: "bank",
    id: String(r.id),
    date: String(r.d),
    description: String(r.description),
    reference: (r.reference_number as string | null) ?? null,
    amount: fmt(m(r.debit).plus(m(r.credit))),
    matchStatus: String(r.match_status),
    ignoreReason: (r.ignore_reason as string | null) ?? null,
  });
  const live = bankRows.filter((r) => r.match_status !== "ignored");
  const ignored = bankRows.filter((r) => r.match_status === "ignored");
  const bankCreditsNotInBooks = live.filter((r) => m(r.credit).gt(0)).map(toBankItem);
  const bankDebitsNotInBooks = live.filter((r) => m(r.debit).gt(0)).map(toBankItem);
  const excludedRows = ignored.map((r) => ({ ...toBankItem(r), direction: m(r.credit).gt(0) ? "credit" : "debit" }));

  const total = (items: ReconItem[]) => sumMoney(items.map((i) => money(i.amount)));
  const dit = total(depositsInTransit);
  const unp = total(unpresentedPayments);
  const bc = total(bankCreditsNotInBooks);
  const bd = total(bankDebitsNotInBooks);
  // Excluded rows are still part of the bank balance; they reconcile with their reason on record.
  const exNet = sumMoney(ignored.map((r) => m(r.credit).minus(m(r.debit))));
  const adjusted = bookBalance.minus(dit).plus(unp).plus(bc).minus(bd).plus(exNet);

  const computed = await statementBalanceAsOf(conn, societyId, accountId, asOf);
  let statementBalance: string | null = computed?.balance ?? null;
  let statementBalanceSource: "statement" | "entered" | null = computed ? "statement" : null;
  const warnings: string[] = [];
  if (input.statementBalance !== undefined && input.statementBalance !== null && input.statementBalance !== "") {
    const entered = money(input.statementBalance);
    if (computed && !entered.equals(money(computed.balance))) {
      warnings.push(
        `The entered statement balance ${fmt(entered)} differs from the imported statement (${computed.balance}); the imported figure is used`
      );
    } else if (!computed) {
      statementBalance = fmt(entered);
      statementBalanceSource = "entered";
    }
  }
  if (!statementBalance) {
    warnings.push("No imported statement covers this date: enter the bank statement balance to reconcile");
  }

  const pending = rowsOf(
    await conn.execute(sql`
      SELECT COUNT(*) FILTER (WHERE t.match_status = 'suggested')::int AS suggested,
             COUNT(*) FILTER (WHERE t.match_status = 'ambiguous')::int AS ambiguous,
             COUNT(*) FILTER (WHERE t.match_status = 'unmatched')::int AS unmatched
      FROM bank_statement_transactions t
      JOIN bank_statement_imports i ON i.society_id = t.society_id AND i.id = t.import_id
      WHERE t.society_id = ${societyId} AND t.account_id = ${accountId} AND i.status = 'active'
        AND t.transaction_date <= ${asOf}`)
  )[0];
  const last = rowsOf(
    await conn.execute(sql`
      SELECT id, as_of_date::text AS d FROM bank_reconciliations
      WHERE society_id = ${societyId} AND account_id = ${accountId} AND status = 'approved'
      ORDER BY as_of_date DESC LIMIT 1`)
  )[0];
  const difference = statementBalance === null ? null : money(statementBalance).minus(adjusted);

  return {
    account: ledger,
    asOf,
    bookBalance: fmt(bookBalance),
    depositsInTransit: { items: depositsInTransit, total: fmt(dit) },
    unpresentedPayments: { items: unpresentedPayments, total: fmt(unp) },
    bankCreditsNotInBooks: { items: bankCreditsNotInBooks, total: fmt(bc) },
    bankDebitsNotInBooks: { items: bankDebitsNotInBooks, total: fmt(bd) },
    excludedRows: { items: excludedRows, net: fmt(exNet) },
    cancelledPairs: hidden.size / 2,
    adjustedBalance: fmt(adjusted),
    statementBalance,
    statementBalanceSource,
    difference: difference === null ? null : fmt(difference),
    isReconciled: difference !== null && difference.equals(ZERO),
    pendingReview: {
      suggested: Number(pending.suggested),
      ambiguous: Number(pending.ambiguous),
      unmatched: Number(pending.unmatched),
    },
    lastApproved: last ? { id: String(last.id), asOf: String(last.d) } : null,
    warnings,
  };
}

export type ReconciliationStatement = Awaited<ReturnType<typeof computeReconciliation>>;

/**
 * Approves the reconciliation as of a date: only when the difference is nil and every suggestion up to
 * that date has been reviewed. Stores a snapshot and locks the matched / excluded statement rows up to
 * that date so the approved figures cannot drift.
 */
export async function approveReconciliation(input: {
  societyId: string;
  userId: string;
  accountId: string;
  asOf: string;
  statementBalance?: string | null;
  notes?: string | null;
}) {
  if (!isDate(input.asOf)) throw new AccountingError("Invalid as-of date", "INVALID_DATE", 400);
  if (input.asOf > todayIst()) throw new AccountingError("Cannot reconcile a future date", "FUTURE_DATE", 422);
  await getBankLedger(db, input.societyId, input.accountId);
  const out = await db.transaction(async (tx) => {
    await lockBankLedger(tx, input.societyId, input.accountId);
    const rec = await computeReconciliation(input, tx);
    if (rec.lastApproved && rec.lastApproved.asOf >= input.asOf) {
      throw new AccountingError(
        `A reconciliation is already approved up to ${rec.lastApproved.asOf}; choose a later date or reopen it`,
        "ALREADY_RECONCILED",
        409
      );
    }
    if (rec.statementBalance === null) {
      throw new AccountingError("Enter the bank statement balance for this date", "STATEMENT_BALANCE_REQUIRED", 422);
    }
    if (rec.pendingReview.suggested + rec.pendingReview.ambiguous > 0) {
      throw new AccountingError(
        "Review the suggested and ambiguous matches up to this date first (confirm or dismiss them)",
        "PENDING_REVIEW",
        409,
        { pendingReview: rec.pendingReview }
      );
    }
    if (!rec.isReconciled) {
      throw new AccountingError(`The reconciliation does not tally: difference ${rec.difference}`, "NOT_RECONCILED", 422, {
        difference: rec.difference,
      });
    }
    const now = new Date();
    const [row] = await tx
      .insert(bankReconciliations)
      .values({
        societyId: input.societyId,
        accountId: input.accountId,
        asOfDate: input.asOf,
        statementClosingBalance: rec.statementBalance,
        bookClosingBalance: rec.bookBalance,
        reconcilingDifference: "0.00",
        status: "approved",
        report: rec,
        notes: input.notes?.trim() || null,
        preparedByUserId: input.userId,
        approvedByUserId: input.userId,
        approvedAt: now,
      })
      .returning();
    const locked = await tx.execute(sql`
      UPDATE bank_statement_transactions t SET reconciliation_id = ${row.id}
      FROM bank_statement_imports i
      WHERE i.society_id = t.society_id AND i.id = t.import_id AND i.status = 'active'
        AND t.society_id = ${input.societyId} AND t.account_id = ${input.accountId}
        AND t.transaction_date <= ${input.asOf} AND t.reconciliation_id IS NULL
        AND t.match_status IN ('matched','ignored')
      RETURNING t.id`);
    return { reconciliation: row, lockedRows: locked.rows.length };
  });
  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.userId,
    action: "bank.reconciliation.approve",
    entityType: "bank_reconciliations",
    entityId: out.reconciliation.id,
    metadata: { accountId: input.accountId, asOf: input.asOf, lockedRows: out.lockedRows },
  });
  return out;
}

/** Reopens the latest approved reconciliation of a ledger, unlocking its statement rows. */
export async function reopenReconciliation(input: { societyId: string; userId: string; reconciliationId: string; reason: string }) {
  const reason = input.reason?.trim();
  if (!reason || reason.length < 3) throw new AccountingError("Give a reason (at least 3 characters)", "REASON_REQUIRED", 400);
  const out = await db.transaction(async (tx) => {
    const r = rowsOf(
      await tx.execute(sql`SELECT id, account_id, status, as_of_date::text AS d FROM bank_reconciliations
                           WHERE society_id = ${input.societyId} AND id = ${input.reconciliationId}`)
    )[0];
    if (!r) throw new AccountingError("Reconciliation not found", "NOT_FOUND", 404);
    await lockBankLedger(tx, input.societyId, String(r.account_id));
    if (r.status !== "approved") throw new AccountingError("This reconciliation is already reopened", "INVALID_STATE", 409);
    const later = await tx.execute(sql`
      SELECT 1 FROM bank_reconciliations WHERE society_id = ${input.societyId} AND account_id = ${String(r.account_id)}
        AND status = 'approved' AND as_of_date > ${String(r.d)} LIMIT 1`);
    if (later.rows.length) {
      throw new AccountingError("Only the latest approved reconciliation can be reopened", "NOT_LATEST", 409);
    }
    await tx.execute(sql`
      UPDATE bank_reconciliations SET status = 'reopened', reopened_at = now(),
        reopened_by_user_id = ${input.userId}, reopen_reason = ${reason}
      WHERE society_id = ${input.societyId} AND id = ${input.reconciliationId}`);
    const unlocked = await tx.execute(sql`
      UPDATE bank_statement_transactions SET reconciliation_id = NULL
      WHERE society_id = ${input.societyId} AND reconciliation_id = ${input.reconciliationId} RETURNING id`);
    return { accountId: String(r.account_id), asOf: String(r.d), unlockedRows: unlocked.rows.length };
  });
  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.userId,
    action: "bank.reconciliation.reopen",
    entityType: "bank_reconciliations",
    entityId: input.reconciliationId,
    metadata: { ...out, reason },
  });
  return out;
}

/** Drops the suggestions on a row the reviewer rejected; the row becomes unmatched. */
export async function dismissSuggestions(input: { societyId: string; userId: string; statementTransactionId: string }) {
  await db.transaction(async (tx) => {
    const r = rowsOf(
      await tx.execute(sql`SELECT account_id, match_status, reconciliation_id FROM bank_statement_transactions
                           WHERE society_id = ${input.societyId} AND id = ${input.statementTransactionId}`)
    )[0];
    if (!r) throw new AccountingError("Statement row not found", "NOT_FOUND", 404);
    await lockBankLedger(tx, input.societyId, String(r.account_id));
    if (!["suggested", "ambiguous"].includes(String(r.match_status))) {
      throw new AccountingError("This row has no suggestions to dismiss", "INVALID_STATE", 409);
    }
    await tx.execute(sql`DELETE FROM bank_statement_matches WHERE society_id = ${input.societyId}
                         AND statement_transaction_id = ${input.statementTransactionId} AND status = 'suggested'`);
    await refreshRowStatuses(tx, input.societyId, [input.statementTransactionId]);
  });
  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.userId,
    action: "bank.match.dismiss",
    entityType: "bank_statement_transactions",
    entityId: input.statementTransactionId,
  });
  return { ok: true };
}

export async function listReconciliations(societyId: string, accountId?: string) {
  const res = await db.execute(sql`
    SELECT r.id, r.account_id, a.code AS account_code, a.name AS account_name, r.as_of_date::text AS as_of,
           r.statement_closing_balance, r.book_closing_balance, r.reconciling_difference, r.status, r.notes,
           r.approved_at, ua.full_name AS approved_by, r.reopened_at, ur.full_name AS reopened_by, r.reopen_reason,
           (SELECT COUNT(*)::int FROM bank_statement_transactions t WHERE t.society_id = r.society_id AND t.reconciliation_id = r.id) AS locked_rows
    FROM bank_reconciliations r
    JOIN chart_of_accounts a ON a.society_id = r.society_id AND a.id = r.account_id
    LEFT JOIN users ua ON ua.id = r.approved_by_user_id
    LEFT JOIN users ur ON ur.id = r.reopened_by_user_id
    WHERE r.society_id = ${societyId} ${accountId ? sql`AND r.account_id = ${accountId}` : sql``}
    ORDER BY r.as_of_date DESC, r.created_at DESC`);
  return rowsOf(res).map((r) => ({
    id: String(r.id),
    accountId: String(r.account_id),
    accountCode: String(r.account_code),
    accountName: String(r.account_name),
    asOf: String(r.as_of),
    statementBalance: fmt(m(r.statement_closing_balance)),
    bookBalance: fmt(m(r.book_closing_balance)),
    difference: fmt(m(r.reconciling_difference)),
    status: String(r.status),
    notes: (r.notes as string | null) ?? null,
    approvedAt: r.approved_at,
    approvedBy: (r.approved_by as string | null) ?? null,
    reopenedAt: r.reopened_at ?? null,
    reopenedBy: (r.reopened_by as string | null) ?? null,
    reopenReason: (r.reopen_reason as string | null) ?? null,
    lockedRows: Number(r.locked_rows),
  }));
}

export async function getReconciliation(societyId: string, reconciliationId: string) {
  const list = rowsOf(
    await db.execute(sql`SELECT account_id, report FROM bank_reconciliations WHERE society_id = ${societyId} AND id = ${reconciliationId}`)
  )[0];
  if (!list) throw new AccountingError("Reconciliation not found", "NOT_FOUND", 404);
  const meta = (await listReconciliations(societyId, String(list.account_id))).find((r) => r.id === reconciliationId)!;
  return { ...meta, report: list.report as ReconciliationStatement };
}

/** Every bank ledger with its book balance and reconciliation progress. */
export async function bankLedgersOverview(societyId: string) {
  const res = await db.execute(sql`
    SELECT a.id, a.code, a.name, a.is_active,
      (SELECT COALESCE(SUM(l.debit - l.credit), 0) FROM journal_lines l
         JOIN journal_entries e ON e.society_id = l.society_id AND e.id = l.journal_entry_id
        WHERE l.society_id = a.society_id AND l.account_id = a.id AND e.status IN ('posted','reversed')
          AND l.entry_date <= ${todayIst()}) AS book_balance,
      (SELECT MAX(statement_to_date)::text FROM bank_statement_imports i
        WHERE i.society_id = a.society_id AND i.account_id = a.id AND i.status = 'active') AS statement_to,
      (SELECT MAX(as_of_date)::text FROM bank_reconciliations r
        WHERE r.society_id = a.society_id AND r.account_id = a.id AND r.status = 'approved') AS reconciled_to,
      (SELECT COUNT(*)::int FROM bank_statement_transactions t
         JOIN bank_statement_imports i ON i.society_id = t.society_id AND i.id = t.import_id AND i.status = 'active'
        WHERE t.society_id = a.society_id AND t.account_id = a.id
          AND t.match_status IN ('unmatched','suggested','ambiguous')) AS to_review,
      EXISTS (SELECT 1 FROM bank_statement_matches mm
        WHERE mm.society_id = a.society_id AND mm.account_id = a.id AND mm.method = 'opening'
          AND mm.status = 'confirmed' AND mm.removed_at IS NULL) AS starting_point_set
    FROM chart_of_accounts a
    WHERE a.society_id = ${societyId} AND a.cash_bank_type = 'bank'
    ORDER BY a.code`);
  return rowsOf(res).map((r) => ({
    id: String(r.id),
    code: String(r.code),
    name: String(r.name),
    isActive: Boolean(r.is_active),
    bookBalance: fmt(m(r.book_balance)),
    statementTo: (r.statement_to as string | null) ?? null,
    reconciledTo: (r.reconciled_to as string | null) ?? null,
    rowsToReview: Number(r.to_review),
    /** Book entries before the first statement have been marked as cleared (opening clearance). */
    startingPointSet: Boolean(r.starting_point_set),
  }));
}
