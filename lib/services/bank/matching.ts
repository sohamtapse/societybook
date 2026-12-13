import { sql } from "drizzle-orm";
import { db } from "@/db";
import { bankStatementMatches } from "@/db/schema";
import { AccountingError } from "@/lib/accounting/errors";
import { fmt, money, sumMoney } from "@/lib/accounting/money";
import { logSocietyAction } from "@/lib/audit";
import { postJournalEntry } from "@/lib/services/accounting/posting";
import type { DbTx } from "@/lib/services/accounting/types";
import { entryReference } from "@/lib/services/reports/common";
import { getBankLedger, lockBankLedger, refreshRowStatuses } from "./common";

/**
 * Matching statement rows with book (journal) lines on the same bank ledger.
 *
 * Auto-matching only SUGGESTS: same direction, same amount, date close by, scored higher when the
 * cheque number / UTR appears in the statement text. A suggestion clears nothing; only an explicit
 * confirm (by a user with bank.reconcile) does. Two equally good candidates are left "ambiguous".
 */

/** Book lines may be dated up to this many days before / after the bank date. */
const BOOK_BEFORE_DAYS = 60;
const BOOK_AFTER_DAYS = 10;
const MAX_SUGGESTIONS = 5;

type Row = Record<string, unknown>;
const rowsOf = (r: { rows: unknown[] }) => r.rows as Row[];

interface StmtRow {
  id: string;
  date: string;
  description: string;
  reference: string | null;
  debit: string;
  credit: string;
}

interface BookLine {
  id: string;
  entryId: string;
  date: string;
  debit: string;
  credit: string;
  text: string;
  reference: string | null;
}

/** Book lines on the ledger not yet cleared by a live confirmed match. */
async function openBookLines(tx: DbTx, societyId: string, accountId: string, from: string, to: string): Promise<BookLine[]> {
  const res = await tx.execute(sql`
    SELECT l.id, l.journal_entry_id, l.entry_date::text AS entry_date, l.debit, l.credit,
           e.voucher_number, e.description, l.narration, ref.reference
    FROM journal_lines l
    JOIN journal_entries e ON e.society_id = l.society_id AND e.id = l.journal_entry_id
    LEFT JOIN LATERAL (${entryReference(sql`e`)}) ref ON true
    WHERE l.society_id = ${societyId} AND l.account_id = ${accountId} AND e.status IN ('posted','reversed')
      AND l.entry_date >= ${from} AND l.entry_date <= ${to}
      AND NOT EXISTS (SELECT 1 FROM bank_statement_matches m WHERE m.society_id = l.society_id
                        AND m.journal_line_id = l.id AND m.status = 'confirmed' AND m.removed_at IS NULL)`);
  return rowsOf(res).map((r) => ({
    id: String(r.id),
    entryId: String(r.journal_entry_id),
    date: String(r.entry_date),
    debit: String(r.debit),
    credit: String(r.credit),
    text: [r.voucher_number, r.description, r.narration].filter(Boolean).join(" "),
    reference: (r.reference as string | null) ?? null,
  }));
}

const days = (a: string, b: string) => Math.round((Date.parse(a) - Date.parse(b)) / 86_400_000);
const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * 86_400_000).toISOString().slice(0, 10);

/** Reference tokens (cheque numbers, UTRs): 4+ alphanumerics; numbers compared without leading zeros
 * (so cheque "000456" in the books matches "456" or "000456" on the statement). */
function tokens(s: string | null | undefined): string[] {
  if (!s) return [];
  return (s.toUpperCase().match(/[A-Z0-9]{4,}/g) ?? []).map((t) => (/^\d+$/.test(t) ? t.replace(/^0+/, "") || "0" : t));
}
function referenceHit(book: BookLine, row: StmtRow): boolean {
  const refs = tokens(book.reference);
  if (!refs.length) return false;
  const rowToks = new Set([...tokens(row.reference), ...tokens(row.description)]);
  const rowText = `${row.reference ?? ""} ${row.description}`.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return refs.some((t) => rowToks.has(t) || (t.length >= 6 && rowText.includes(t)));
}

function score(book: BookLine, row: StmtRow): number {
  const gap = Math.abs(days(row.date, book.date));
  let s = 50;
  if (referenceHit(book, row)) s += 40;
  s += gap === 0 ? 20 : gap <= 2 ? 15 : gap <= 7 ? 10 : gap <= 30 ? 5 : 0;
  return s;
}

/**
 * Rebuilds suggestions for the ledger's open statement rows (optionally one import). Rows already
 * matched, ignored or locked are untouched. Returns how many rows got one / several / no suggestion.
 */
export async function autoMatchInTx(tx: DbTx, input: { societyId: string; accountId: string; importId?: string }) {
  const rows: StmtRow[] = rowsOf(
    await tx.execute(sql`
      SELECT t.id, t.transaction_date::text AS d, t.description, t.reference_number, t.debit, t.credit
      FROM bank_statement_transactions t
      JOIN bank_statement_imports i ON i.society_id = t.society_id AND i.id = t.import_id
      WHERE t.society_id = ${input.societyId} AND t.account_id = ${input.accountId} AND i.status = 'active'
        AND t.reconciliation_id IS NULL AND t.match_status IN ('unmatched','suggested','ambiguous')
        ${input.importId ? sql`AND t.import_id = ${input.importId}` : sql``}
      ORDER BY t.transaction_date, t.row_number`)
  ).map((r) => ({
    id: String(r.id),
    date: String(r.d),
    description: String(r.description),
    reference: (r.reference_number as string | null) ?? null,
    debit: String(r.debit),
    credit: String(r.credit),
  }));
  if (!rows.length) return { suggested: 0, ambiguous: 0, unmatched: 0 };
  const ids = rows.map((r) => r.id);
  await tx.execute(sql`
    DELETE FROM bank_statement_matches WHERE society_id = ${input.societyId} AND status = 'suggested'
      AND statement_transaction_id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`);

  const lines = await openBookLines(
    tx,
    input.societyId,
    input.accountId,
    addDays(rows[0].date, -BOOK_BEFORE_DAYS),
    addDays(rows[rows.length - 1].date, BOOK_AFTER_DAYS)
  );
  // Candidates per row.
  const cands = new Map<string, Array<{ line: BookLine; score: number }>>();
  for (const row of rows) {
    const deposit = money(row.credit).gt(0);
    const amount = deposit ? money(row.credit) : money(row.debit);
    const list = lines
      .filter((l) => {
        const v = deposit ? money(l.debit) : money(l.credit);
        if (!v.equals(amount)) return false;
        const gap = days(row.date, l.date); // positive = book earlier than bank
        return gap <= BOOK_BEFORE_DAYS && gap >= -BOOK_AFTER_DAYS;
      })
      .map((l) => ({ line: l, score: score(l, row) }))
      .sort((a, b) => b.score - a.score);
    cands.set(row.id, list);
  }
  // A single best candidate is a tentative pick; ties are ambiguous.
  const pick = new Map<string, { lineId: string; score: number }>();
  for (const row of rows) {
    const list = cands.get(row.id)!;
    if (list.length && (list.length === 1 || list[0].score > list[1].score)) {
      pick.set(row.id, { lineId: list[0].line.id, score: list[0].score });
    }
  }
  // Two rows picking the same book line: only a strictly better row keeps it.
  const byLine = new Map<string, string[]>();
  for (const [rowId, p] of pick) byLine.set(p.lineId, [...(byLine.get(p.lineId) ?? []), rowId]);
  for (const [, rowIds] of byLine) {
    if (rowIds.length < 2) continue;
    const best = Math.max(...rowIds.map((r) => pick.get(r)!.score));
    const winners = rowIds.filter((r) => pick.get(r)!.score === best);
    for (const r of rowIds) if (winners.length > 1 || r !== winners[0]) pick.delete(r);
  }
  const inserts: Array<typeof bankStatementMatches.$inferInsert> = [];
  let suggested = 0;
  let ambiguous = 0;
  for (const row of rows) {
    const list = cands.get(row.id)!;
    const p = pick.get(row.id);
    const chosen = p ? list.filter((c) => c.line.id === p.lineId) : list.slice(0, MAX_SUGGESTIONS);
    if (!chosen.length) continue;
    if (chosen.length === 1) suggested++;
    else ambiguous++;
    for (const c of chosen) {
      inserts.push({
        societyId: input.societyId,
        statementTransactionId: row.id,
        accountId: input.accountId,
        journalLineId: c.line.id,
        journalEntryId: c.line.entryId,
        amount: fmt(money(c.line.debit).plus(money(c.line.credit))),
        status: "suggested",
        method: "auto",
        score: c.score,
      });
    }
  }
  for (let i = 0; i < inserts.length; i += 500) await tx.insert(bankStatementMatches).values(inserts.slice(i, i + 500));
  await refreshRowStatuses(tx, input.societyId, ids);
  return { suggested, ambiguous, unmatched: rows.length - suggested - ambiguous };
}

export async function autoMatch(input: { societyId: string; userId: string; accountId: string; importId?: string }) {
  await getBankLedger(db, input.societyId, input.accountId);
  return db.transaction(async (tx) => {
    await lockBankLedger(tx, input.societyId, input.accountId);
    return autoMatchInTx(tx, input);
  });
}

async function loadRowForUpdate(tx: DbTx, societyId: string, rowId: string) {
  const res = await tx.execute(sql`
    SELECT t.id, t.account_id, t.transaction_date::text AS d, t.debit, t.credit, t.match_status, t.reconciliation_id,
           i.status AS import_status
    FROM bank_statement_transactions t
    JOIN bank_statement_imports i ON i.society_id = t.society_id AND i.id = t.import_id
    WHERE t.society_id = ${societyId} AND t.id = ${rowId}`);
  const r = rowsOf(res)[0];
  if (!r) throw new AccountingError("Statement row not found", "NOT_FOUND", 404);
  await lockBankLedger(tx, societyId, String(r.account_id));
  const fresh = rowsOf(
    await tx.execute(sql`SELECT match_status, reconciliation_id FROM bank_statement_transactions
                         WHERE society_id = ${societyId} AND id = ${rowId} FOR UPDATE`)
  )[0];
  return {
    id: String(r.id),
    accountId: String(r.account_id),
    date: String(r.d),
    debit: String(r.debit),
    credit: String(r.credit),
    status: String(fresh.match_status),
    locked: fresh.reconciliation_id !== null,
    importActive: r.import_status === "active",
  };
}

function assertOpen(row: Awaited<ReturnType<typeof loadRowForUpdate>>) {
  if (!row.importActive) throw new AccountingError("This statement import was discarded", "INVALID_STATE", 409);
  if (row.locked) {
    throw new AccountingError("This row is part of an approved bank reconciliation", "ROW_LOCKED", 409);
  }
}

/** Confirms that the statement row is the given book line(s); their total must equal the row amount. */
export async function confirmMatch(input: {
  societyId: string;
  userId: string;
  statementTransactionId: string;
  journalLineIds: string[];
}) {
  const lineIds = [...new Set(input.journalLineIds)];
  if (!lineIds.length) throw new AccountingError("Choose at least one book entry", "NOTHING_TO_MATCH", 400);
  if (lineIds.length > 50) throw new AccountingError("At most 50 book entries per statement row", "TOO_MANY", 400);
  const out = await db.transaction(async (tx) => {
    const row = await loadRowForUpdate(tx, input.societyId, input.statementTransactionId);
    assertOpen(row);
    if (row.status === "matched") throw new AccountingError("This row is already matched; unmatch it first", "INVALID_STATE", 409);
    if (row.status === "ignored") throw new AccountingError("This row is excluded; include it again first", "INVALID_STATE", 409);
    const deposit = money(row.credit).gt(0);
    const amount = deposit ? money(row.credit) : money(row.debit);
    const lines = rowsOf(
      await tx.execute(sql`
        SELECT l.id, l.journal_entry_id, l.account_id, l.debit, l.credit, e.status,
          EXISTS (SELECT 1 FROM bank_statement_matches m WHERE m.society_id = l.society_id AND m.journal_line_id = l.id
                    AND m.status = 'confirmed' AND m.removed_at IS NULL) AS cleared
        FROM journal_lines l JOIN journal_entries e ON e.society_id = l.society_id AND e.id = l.journal_entry_id
        WHERE l.society_id = ${input.societyId} AND l.id IN (${sql.join(lineIds.map((i) => sql`${i}`), sql`, `)})`)
    );
    if (lines.length !== lineIds.length) throw new AccountingError("Book entry not found", "NOT_FOUND", 404);
    for (const l of lines) {
      if (String(l.account_id) !== row.accountId) {
        throw new AccountingError("A book entry is on a different ledger", "ACCOUNT_MISMATCH", 422);
      }
      if (l.cleared) throw new AccountingError("A book entry is already matched to another statement row", "ALREADY_MATCHED", 409);
      if (!["posted", "reversed"].includes(String(l.status))) {
        throw new AccountingError("Only posted entries can be matched", "INVALID_STATE", 422);
      }
      const v = deposit ? money(String(l.debit)) : money(String(l.credit));
      if (!v.gt(0)) {
        throw new AccountingError(
          deposit ? "A deposit can only match receipts into the bank" : "A withdrawal can only match payments from the bank",
          "DIRECTION_MISMATCH",
          422
        );
      }
    }
    const total = sumMoney(lines.map((l) => (deposit ? money(String(l.debit)) : money(String(l.credit)))));
    if (!total.equals(amount)) {
      throw new AccountingError(
        `The book entries total ${fmt(total)} but the statement row is ${fmt(amount)}`,
        "AMOUNT_MISMATCH",
        422
      );
    }
    // Suggestions for this row go; suggestions elsewhere pointing at these lines go too.
    const touched = rowsOf(
      await tx.execute(sql`
        DELETE FROM bank_statement_matches WHERE society_id = ${input.societyId} AND status = 'suggested'
          AND (statement_transaction_id = ${row.id}
               OR journal_line_id IN (${sql.join(lineIds.map((i) => sql`${i}`), sql`, `)}))
        RETURNING statement_transaction_id`)
    ).map((r) => String(r.statement_transaction_id));
    const now = new Date();
    await tx.insert(bankStatementMatches).values(
      lines.map((l) => ({
        societyId: input.societyId,
        statementTransactionId: row.id,
        accountId: row.accountId,
        journalLineId: String(l.id),
        journalEntryId: String(l.journal_entry_id),
        amount: fmt(deposit ? money(String(l.debit)) : money(String(l.credit))),
        status: "confirmed",
        method: "manual",
        createdByUserId: input.userId,
        confirmedByUserId: input.userId,
        confirmedAt: now,
      }))
    );
    await tx.execute(sql`UPDATE bank_statement_transactions SET match_status = 'matched'
                         WHERE society_id = ${input.societyId} AND id = ${row.id}`);
    await refreshRowStatuses(tx, input.societyId, touched.filter((t) => t !== row.id));
    return { statementTransactionId: row.id, lines: lineIds.length, amount: fmt(amount) };
  });
  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.userId,
    action: "bank.match.confirm",
    entityType: "bank_statement_transactions",
    entityId: input.statementTransactionId,
    metadata: { journalLineIds: lineIds },
  });
  return out;
}

/**
 * Accepts the single suggestion of every row that has exactly one (status 'suggested'), for the
 * ledger or for the listed rows. Ambiguous rows are left for a person to decide.
 */
export async function confirmSuggestions(input: {
  societyId: string;
  userId: string;
  accountId: string;
  statementTransactionIds?: string[];
}) {
  await getBankLedger(db, input.societyId, input.accountId);
  const res = await db.execute(sql`
    SELECT m.statement_transaction_id, m.journal_line_id FROM bank_statement_matches m
    JOIN bank_statement_transactions t ON t.society_id = m.society_id AND t.id = m.statement_transaction_id
    WHERE m.society_id = ${input.societyId} AND m.status = 'suggested' AND t.account_id = ${input.accountId}
      AND t.match_status = 'suggested' AND t.reconciliation_id IS NULL
      ${
        input.statementTransactionIds?.length
          ? sql`AND t.id IN (${sql.join(input.statementTransactionIds.map((i) => sql`${i}`), sql`, `)})`
          : sql``
      }`);
  let confirmed = 0;
  const skipped: string[] = [];
  for (const r of rowsOf(res)) {
    try {
      await confirmMatch({
        societyId: input.societyId,
        userId: input.userId,
        statementTransactionId: String(r.statement_transaction_id),
        journalLineIds: [String(r.journal_line_id)],
      });
      confirmed++;
    } catch (e) {
      if (e instanceof AccountingError && e.status < 500) skipped.push(String(r.statement_transaction_id));
      else throw e;
    }
  }
  return { confirmed, skipped };
}

/** Releases a confirmed match (the row and its book entries become open again). */
export async function unmatchRow(input: { societyId: string; userId: string; statementTransactionId: string }) {
  const out = await db.transaction(async (tx) => {
    const row = await loadRowForUpdate(tx, input.societyId, input.statementTransactionId);
    assertOpen(row);
    if (row.status !== "matched") throw new AccountingError("This row is not matched", "INVALID_STATE", 409);
    const released = await tx.execute(sql`
      UPDATE bank_statement_matches SET removed_at = now(), removed_by_user_id = ${input.userId}
      WHERE society_id = ${input.societyId} AND statement_transaction_id = ${row.id}
        AND status = 'confirmed' AND removed_at IS NULL
      RETURNING journal_line_id`);
    await tx.execute(sql`UPDATE bank_statement_transactions SET match_status = 'unmatched'
                         WHERE society_id = ${input.societyId} AND id = ${row.id}`);
    return { released: released.rows.length };
  });
  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.userId,
    action: "bank.match.remove",
    entityType: "bank_statement_transactions",
    entityId: input.statementTransactionId,
  });
  return out;
}

/**
 * Excludes a statement row from reconciliation (e.g. a duplicated line in the bank's file), with a
 * reason. Excluded rows are listed separately on the reconciliation statement.
 */
export async function ignoreRow(input: { societyId: string; userId: string; statementTransactionId: string; reason: string }) {
  const reason = input.reason?.trim();
  if (!reason || reason.length < 3) throw new AccountingError("Give a reason (at least 3 characters)", "REASON_REQUIRED", 400);
  await db.transaction(async (tx) => {
    const row = await loadRowForUpdate(tx, input.societyId, input.statementTransactionId);
    assertOpen(row);
    if (row.status === "matched") throw new AccountingError("Unmatch the row before excluding it", "INVALID_STATE", 409);
    if (row.status === "ignored") throw new AccountingError("This row is already excluded", "INVALID_STATE", 409);
    await tx.execute(sql`DELETE FROM bank_statement_matches WHERE society_id = ${input.societyId}
                         AND statement_transaction_id = ${row.id} AND status = 'suggested'`);
    await tx.execute(sql`
      UPDATE bank_statement_transactions SET match_status = 'ignored', ignore_reason = ${reason},
        ignored_by_user_id = ${input.userId}, ignored_at = now()
      WHERE society_id = ${input.societyId} AND id = ${row.id}`);
  });
  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.userId,
    action: "bank.row.ignore",
    entityType: "bank_statement_transactions",
    entityId: input.statementTransactionId,
    metadata: { reason },
  });
  return { ok: true };
}

export async function unignoreRow(input: { societyId: string; userId: string; statementTransactionId: string }) {
  await db.transaction(async (tx) => {
    const row = await loadRowForUpdate(tx, input.societyId, input.statementTransactionId);
    assertOpen(row);
    if (row.status !== "ignored") throw new AccountingError("This row is not excluded", "INVALID_STATE", 409);
    await tx.execute(sql`
      UPDATE bank_statement_transactions SET match_status = 'unmatched', ignore_reason = NULL,
        ignored_by_user_id = NULL, ignored_at = NULL
      WHERE society_id = ${input.societyId} AND id = ${row.id}`);
  });
  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.userId,
    action: "bank.row.unignore",
    entityType: "bank_statement_transactions",
    entityId: input.statementTransactionId,
  });
  return { ok: true };
}

/**
 * Books a bank-only item (bank charges, interest credited, a direct debit) through the central posting
 * service — an explicit, authorised accounting action — and matches it to the statement row.
 * Withdrawal: Dr counter account / Cr bank. Deposit: Dr bank / Cr counter account.
 */
export async function postBankAdjustment(input: {
  societyId: string;
  userId: string;
  statementTransactionId: string;
  counterAccountId: string;
  narration?: string | null;
}) {
  const out = await db.transaction(async (tx) => {
    const row = await loadRowForUpdate(tx, input.societyId, input.statementTransactionId);
    assertOpen(row);
    if (row.status === "matched" || row.status === "ignored") {
      throw new AccountingError("Only an unmatched statement row can be booked", "INVALID_STATE", 409);
    }
    const counter = rowsOf(
      await tx.execute(sql`
        SELECT id, name, account_type, is_group, is_active, requires_flat, requires_vendor, requires_fund
        FROM chart_of_accounts WHERE society_id = ${input.societyId} AND id = ${input.counterAccountId}`)
    )[0];
    if (!counter) throw new AccountingError("Account not found", "NOT_FOUND", 404);
    if (String(counter.id) === row.accountId) throw new AccountingError("Choose a different account", "INVALID_ACCOUNT", 422);
    if (counter.is_group || !counter.is_active || counter.requires_flat || counter.requires_vendor || counter.requires_fund) {
      throw new AccountingError(
        "Choose an active ledger without flat/vendor/fund dimensions (e.g. Bank Charges, Bank Interest Income)",
        "INVALID_ACCOUNT",
        422
      );
    }
    const stmt = rowsOf(
      await tx.execute(sql`SELECT description, reference_number FROM bank_statement_transactions
                           WHERE society_id = ${input.societyId} AND id = ${row.id}`)
    )[0];
    const deposit = money(row.credit).gt(0);
    const amount = fmt(deposit ? money(row.credit) : money(row.debit));
    const narration = (input.narration?.trim() || String(stmt.description)).slice(0, 500);
    const { entry } = await postJournalEntry(
      {
        societyId: input.societyId,
        entryDate: row.date,
        description: `Bank: ${narration}`,
        sourceType: "bank_adjustment",
        sourceId: row.id,
        idempotencyKey: `bankadj:${row.id}`,
        voucherSeries: "BNK",
        createdByUserId: input.userId,
        lines: deposit
          ? [
              { accountId: row.accountId, debit: amount, narration },
              { accountId: input.counterAccountId, credit: amount, narration },
            ]
          : [
              { accountId: input.counterAccountId, debit: amount, narration },
              { accountId: row.accountId, credit: amount, narration },
            ],
      },
      tx
    );
    const bankLine = entry.lines.find((l) => l.accountId === row.accountId)!;
    await tx.execute(sql`DELETE FROM bank_statement_matches WHERE society_id = ${input.societyId}
                         AND statement_transaction_id = ${row.id} AND status = 'suggested'`);
    await tx.insert(bankStatementMatches).values({
      societyId: input.societyId,
      statementTransactionId: row.id,
      accountId: row.accountId,
      journalLineId: bankLine.id,
      journalEntryId: entry.id,
      amount,
      status: "confirmed",
      method: "adjustment",
      createdByUserId: input.userId,
      confirmedByUserId: input.userId,
      confirmedAt: new Date(),
    });
    await tx.execute(sql`UPDATE bank_statement_transactions SET match_status = 'matched'
                         WHERE society_id = ${input.societyId} AND id = ${row.id}`);
    return { journalEntryId: entry.id, voucherNumber: entry.voucherNumber, amount };
  });
  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.userId,
    action: "bank.adjustment.post",
    entityType: "bank_statement_transactions",
    entityId: input.statementTransactionId,
    metadata: { journalEntryId: out.journalEntryId, counterAccountId: input.counterAccountId },
  });
  return out;
}

/**
 * Starting point: book entries dated before the first imported statement that are already reflected
 * in its opening balance are marked cleared ("cleared at start"). Entries the user lists in
 * `keepOpenLineIds` (e.g. cheques issued but not yet presented) stay open and are matched later.
 * Only possible before the ledger's first approved reconciliation.
 */
export async function clearOpeningItems(input: {
  societyId: string;
  userId: string;
  accountId: string;
  keepOpenLineIds?: string[];
  note: string;
}) {
  const note = input.note?.trim();
  if (!note || note.length < 3) throw new AccountingError("Give a note (at least 3 characters)", "REASON_REQUIRED", 400);
  await getBankLedger(db, input.societyId, input.accountId);
  const out = await db.transaction(async (tx) => {
    await lockBankLedger(tx, input.societyId, input.accountId);
    const approved = await tx.execute(sql`SELECT 1 FROM bank_reconciliations WHERE society_id = ${input.societyId}
                                          AND account_id = ${input.accountId} AND status = 'approved' LIMIT 1`);
    if (approved.rows.length) {
      throw new AccountingError("A reconciliation has already been approved for this ledger", "INVALID_STATE", 409);
    }
    const first = rowsOf(
      await tx.execute(sql`SELECT MIN(statement_from_date)::text AS d FROM bank_statement_imports
                           WHERE society_id = ${input.societyId} AND account_id = ${input.accountId} AND status = 'active'`)
    )[0];
    if (!first?.d) throw new AccountingError("Import the first bank statement before setting the starting point", "NO_STATEMENT", 409);
    const keep = new Set(input.keepOpenLineIds ?? []);
    // Entries already suggested for a statement row are evidently in the statement (e.g. a deposit
    // made on the 5th and credited on the 6th): they stay open to be matched, never cleared here.
    const suggested = await tx.execute(sql`
      SELECT DISTINCT journal_line_id FROM bank_statement_matches
      WHERE society_id = ${input.societyId} AND account_id = ${input.accountId} AND status = 'suggested'`);
    for (const r of rowsOf(suggested)) keep.add(String(r.journal_line_id));
    const open = await openBookLines(tx, input.societyId, input.accountId, "0001-01-01", addDays(String(first.d), -1));
    const toClear = open.filter((l) => !keep.has(l.id));
    if (toClear.length) {
      await tx.insert(bankStatementMatches).values(
        toClear.map((l) => ({
          societyId: input.societyId,
          statementTransactionId: null,
          accountId: input.accountId,
          journalLineId: l.id,
          journalEntryId: l.entryId,
          amount: fmt(money(l.debit).plus(money(l.credit))),
          status: "confirmed",
          method: "opening",
          clearedOn: l.date,
          note,
          createdByUserId: input.userId,
          confirmedByUserId: input.userId,
          confirmedAt: new Date(),
        }))
      );
    }
    return { cleared: toClear.length, keptOpen: open.length - toClear.length, statementStart: String(first.d) };
  });
  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.userId,
    action: "bank.opening.clear",
    entityType: "chart_of_accounts",
    entityId: input.accountId,
    metadata: { ...out, note },
  });
  return out;
}

/** Book entries on the ledger still open (not cleared), for manual matching and the start-point review. */
export async function listOpenBookLines(input: { societyId: string; accountId: string; from?: string; to?: string }) {
  await getBankLedger(db, input.societyId, input.accountId);
  return db.transaction(async (tx) => {
    const lines = await openBookLines(tx, input.societyId, input.accountId, input.from ?? "0001-01-01", input.to ?? "9999-12-31");
    // Lines already suggested for a statement row (the starting point never clears those).
    const sugg = await tx.execute(sql`
      SELECT DISTINCT journal_line_id FROM bank_statement_matches
      WHERE society_id = ${input.societyId} AND account_id = ${input.accountId} AND status = 'suggested'`);
    const suggested = new Set(rowsOf(sugg).map((r) => String(r.journal_line_id)));
    lines.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.text.localeCompare(b.text)));
    return lines.map((l) => ({
      journalLineId: l.id,
      entryId: l.entryId,
      date: l.date,
      description: l.text,
      reference: l.reference,
      receipt: fmt(money(l.debit)),
      payment: fmt(money(l.credit)),
      suggested: suggested.has(l.id),
    }));
  });
}
