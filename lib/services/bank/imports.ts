import { createHash, randomUUID } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { bankStatementImports, bankStatementTransactions } from "@/db/schema";
import { AccountingError } from "@/lib/accounting/errors";
import { fmt, money } from "@/lib/accounting/money";
import { logSocietyAction } from "@/lib/audit";
import { storage } from "@/lib/storage";
import { todayIst } from "@/lib/services/collections/common";
import { putObject } from "@/lib/services/collections/uploads";
import { getBankLedger, lockBankLedger } from "./common";
import { autoMatchInTx } from "./matching";
import { MAX_STATEMENT_BYTES, parseStatement, sniffStatement, type ColumnMapping, type ParseResult } from "./statement-parser";

/**
 * Bank statement imports. An import is evidence: the file is kept in object storage, its rows are
 * immutable, and it is discarded (never deleted). Importing never posts accounting entries.
 */

const MIME = {
  csv: "text/csv",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xls: "application/vnd.ms-excel",
} as const;

export interface StatementCheck extends ParseResult {
  fileName: string;
  fileSha256: string;
  /** Opening balance used (from the file, or entered). */
  opening: string | null;
  closing: string | null;
  canImport: boolean;
}

function safeName(name: string) {
  return (name || "statement").replace(/[^A-Za-z0-9 ._-]/g, "_").trim().slice(0, 200) || "statement";
}

/** Parses the file and runs every check an import would, without saving anything. */
export async function checkStatement(input: {
  societyId: string;
  accountId: string;
  fileName: string;
  bytes: Uint8Array;
  mapping?: ColumnMapping | null;
  openingBalance?: string | null;
}): Promise<StatementCheck> {
  await getBankLedger(db, input.societyId, input.accountId);
  if (input.bytes.length > MAX_STATEMENT_BYTES) {
    throw new AccountingError("The statement file must be under 5 MB", "FILE_TOO_LARGE", 413);
  }
  const parsed = parseStatement(input.bytes, { mapping: input.mapping });
  const fileSha256 = createHash("sha256").update(input.bytes).digest("hex");
  const errors = [...parsed.errors];
  const warnings = [...parsed.warnings];

  let opening = parsed.openingBalance;
  if (input.openingBalance !== undefined && input.openingBalance !== null && input.openingBalance !== "") {
    const entered = money(input.openingBalance);
    if (opening !== null && !entered.equals(money(opening))) {
      errors.push({
        row: null,
        message: `The opening balance entered (${fmt(entered)}) differs from the statement's (${opening})`,
      });
    }
    opening = fmt(entered);
  }
  let closing = parsed.closingBalance;
  if (opening !== null && closing === null) {
    closing = fmt(parsed.rows.reduce((b, r) => b.plus(money(r.credit)).minus(money(r.debit)), money(opening)));
  }
  if (opening === null && parsed.rows.length) {
    warnings.push(
      "The file has no balance column: enter the statement's opening balance, or the bank balance must be typed in when reconciling."
    );
  }
  const today = todayIst();
  const future = parsed.rows.find((r) => r.date > today);
  if (future) errors.push({ row: future.rowNumber, message: "Statement rows cannot be dated in the future" });

  if (parsed.fromDate && parsed.toDate) {
    const [dup] = await db
      .select({ id: bankStatementImports.id })
      .from(bankStatementImports)
      .where(
        and(
          eq(bankStatementImports.societyId, input.societyId),
          eq(bankStatementImports.accountId, input.accountId),
          eq(bankStatementImports.fileSha256, fileSha256),
          eq(bankStatementImports.status, "active")
        )
      )
      .limit(1);
    if (dup) errors.push({ row: null, message: "This file has already been imported for this bank ledger" });
    const overlap = await db.execute(sql`
      SELECT file_name, statement_from_date::text AS f, statement_to_date::text AS t FROM bank_statement_imports
      WHERE society_id = ${input.societyId} AND account_id = ${input.accountId} AND status = 'active'
        AND statement_from_date <= ${parsed.toDate} AND statement_to_date >= ${parsed.fromDate}
      LIMIT 1`);
    const o = overlap.rows[0] as { file_name: string; f: string; t: string } | undefined;
    if (o && !dup) {
      errors.push({
        row: null,
        message: `The dates overlap an earlier import (${o.file_name}, ${o.f} to ${o.t}). Import only the new period, or discard the earlier import first.`,
      });
    }
    // Continuity with the previous statement.
    const prev = await db.execute(sql`
      SELECT closing_balance, statement_to_date::text AS t FROM bank_statement_imports
      WHERE society_id = ${input.societyId} AND account_id = ${input.accountId} AND status = 'active'
        AND statement_to_date < ${parsed.fromDate}
      ORDER BY statement_to_date DESC LIMIT 1`);
    const p = prev.rows[0] as { closing_balance: string | null; t: string } | undefined;
    if (p?.closing_balance != null && opening !== null && !money(p.closing_balance).equals(money(opening))) {
      warnings.push(
        `This statement opens at ${opening} but the previous one (to ${p.t}) closed at ${fmt(money(p.closing_balance))}: a statement may be missing.`
      );
    }
  }
  return {
    ...parsed,
    errors,
    warnings,
    fileName: safeName(input.fileName),
    fileSha256,
    opening,
    closing,
    canImport: errors.length === 0 && parsed.rows.length > 0,
  };
}

export async function importStatement(input: {
  societyId: string;
  userId: string;
  accountId: string;
  bankAccountId?: string | null;
  fileName: string;
  bytes: Uint8Array;
  mapping?: ColumnMapping | null;
  openingBalance?: string | null;
  notes?: string | null;
}) {
  const check = await checkStatement(input);
  if (!check.canImport) {
    throw new AccountingError(
      check.errors.map((e) => (e.row ? `Row ${e.row}: ${e.message}` : e.message)).slice(0, 5).join(" · ") ||
        "The statement has no transactions",
      "INVALID_STATEMENT",
      422,
      { errors: check.errors.slice(0, 50) }
    );
  }
  const kind = sniffStatement(input.bytes)!;
  const importId = randomUUID();
  const objectKey = `societies/${input.societyId}/bank-statements/${importId}.${kind}`;
  // File first: if storage fails nothing is recorded; if the database fails the orphan file is harmless.
  await putObject(objectKey, input.bytes, MIME[kind]);

  const result = await db.transaction(async (tx) => {
    await lockBankLedger(tx, input.societyId, input.accountId);
    // Re-check overlap under the lock (two imports racing).
    const clash = await tx.execute(sql`
      SELECT 1 FROM bank_statement_imports
      WHERE society_id = ${input.societyId} AND account_id = ${input.accountId} AND status = 'active'
        AND statement_from_date <= ${check.toDate} AND statement_to_date >= ${check.fromDate} LIMIT 1`);
    if (clash.rows.length) {
      throw new AccountingError("Another statement for these dates was just imported", "OVERLAPPING_STATEMENT", 409);
    }
    const [imp] = await tx
      .insert(bankStatementImports)
      .values({
        id: importId,
        societyId: input.societyId,
        accountId: input.accountId,
        bankAccountId: input.bankAccountId ?? null,
        fileName: check.fileName,
        fileObjectKey: objectKey,
        fileSha256: check.fileSha256,
        fileMime: MIME[kind],
        columnMapping: check.mapping,
        statementFromDate: check.fromDate!,
        statementToDate: check.toDate!,
        openingBalance: check.opening,
        closingBalance: check.closing,
        rowCount: check.rows.length,
        totalDebit: check.totalDebit,
        totalCredit: check.totalCredit,
        notes: input.notes?.trim() || null,
        importedByUserId: input.userId,
      })
      .returning();
    for (let i = 0; i < check.rows.length; i += 500) {
      await tx.insert(bankStatementTransactions).values(
        check.rows.slice(i, i + 500).map((r, j) => ({
          societyId: input.societyId,
          importId,
          accountId: input.accountId,
          rowNumber: i + j + 1,
          transactionDate: r.date,
          description: r.description,
          referenceNumber: r.reference,
          debit: r.debit,
          credit: r.credit,
          balance: r.balance,
        }))
      );
    }
    const matching = await autoMatchInTx(tx, { societyId: input.societyId, accountId: input.accountId, importId });
    return { imp, matching };
  });
  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.userId,
    action: "bank.statement.import",
    entityType: "bank_statement_imports",
    entityId: importId,
    metadata: {
      accountId: input.accountId,
      file: check.fileName,
      rows: check.rows.length,
      from: check.fromDate,
      to: check.toDate,
    },
  });
  return { import: result.imp, warnings: check.warnings, matching: result.matching };
}

export async function listImports(societyId: string, accountId?: string) {
  const rows = await db.execute(sql`
    SELECT i.id, i.account_id, a.code AS account_code, a.name AS account_name, i.file_name,
           i.statement_from_date::text AS from_date, i.statement_to_date::text AS to_date,
           i.opening_balance, i.closing_balance, i.row_count, i.total_debit, i.total_credit, i.status,
           i.discard_reason, i.created_at, u.full_name AS imported_by,
           (SELECT COUNT(*) FROM bank_statement_transactions t WHERE t.society_id = i.society_id AND t.import_id = i.id
              AND t.match_status = 'matched')::int AS matched,
           (SELECT COUNT(*) FROM bank_statement_transactions t WHERE t.society_id = i.society_id AND t.import_id = i.id
              AND t.match_status = 'ignored')::int AS ignored,
           (SELECT COUNT(*) FROM bank_statement_transactions t WHERE t.society_id = i.society_id AND t.import_id = i.id
              AND t.match_status IN ('suggested','ambiguous'))::int AS to_review
    FROM bank_statement_imports i
    JOIN chart_of_accounts a ON a.society_id = i.society_id AND a.id = i.account_id
    LEFT JOIN users u ON u.id = i.imported_by_user_id
    WHERE i.society_id = ${societyId} ${accountId ? sql`AND i.account_id = ${accountId}` : sql``}
    ORDER BY i.statement_from_date DESC, i.created_at DESC`);
  return (rows.rows as Array<Record<string, unknown>>).map((r) => ({
    id: String(r.id),
    accountId: String(r.account_id),
    accountCode: String(r.account_code),
    accountName: String(r.account_name),
    fileName: String(r.file_name),
    fromDate: String(r.from_date),
    toDate: String(r.to_date),
    openingBalance: r.opening_balance === null ? null : fmt(money(String(r.opening_balance))),
    closingBalance: r.closing_balance === null ? null : fmt(money(String(r.closing_balance))),
    rowCount: Number(r.row_count),
    totalDebit: fmt(money(String(r.total_debit))),
    totalCredit: fmt(money(String(r.total_credit))),
    status: String(r.status),
    discardReason: (r.discard_reason as string | null) ?? null,
    importedBy: (r.imported_by as string | null) ?? null,
    importedAt: r.created_at,
    matched: Number(r.matched),
    ignored: Number(r.ignored),
    toReview: Number(r.to_review),
    unmatched: Number(r.row_count) - Number(r.matched) - Number(r.ignored) - Number(r.to_review),
  }));
}

/** One import with every row and, per row, its confirmed matches and open suggestions. */
export async function getImport(societyId: string, importId: string) {
  const [imp] = (await listImports(societyId)).filter((i) => i.id === importId);
  if (!imp) throw new AccountingError("Statement import not found", "NOT_FOUND", 404);
  const rows = await db
    .select()
    .from(bankStatementTransactions)
    .where(and(eq(bankStatementTransactions.societyId, societyId), eq(bankStatementTransactions.importId, importId)))
    .orderBy(asc(bankStatementTransactions.rowNumber));
  const matches = await db.execute(sql`
    SELECT m.id, m.statement_transaction_id, m.status, m.method, m.score, m.amount, m.journal_line_id,
           e.id AS entry_id, e.voucher_number, e.entry_date::text AS entry_date, e.description, l.narration
    FROM bank_statement_matches m
    JOIN journal_lines l ON l.society_id = m.society_id AND l.id = m.journal_line_id
    JOIN journal_entries e ON e.society_id = m.society_id AND e.id = m.journal_entry_id
    WHERE m.society_id = ${societyId} AND m.removed_at IS NULL AND m.statement_transaction_id IN (
      SELECT id FROM bank_statement_transactions WHERE society_id = ${societyId} AND import_id = ${importId})
    ORDER BY m.score DESC NULLS LAST, e.entry_date`);
  const byRow = new Map<string, Array<Record<string, unknown>>>();
  for (const m of matches.rows as Array<Record<string, unknown>>) {
    const k = String(m.statement_transaction_id);
    if (!byRow.has(k)) byRow.set(k, []);
    byRow.get(k)!.push(m);
  }
  const line = (m: Record<string, unknown>) => ({
    matchId: String(m.id),
    journalLineId: String(m.journal_line_id),
    entryId: String(m.entry_id),
    voucherNumber: String(m.voucher_number),
    entryDate: String(m.entry_date),
    description: String(m.description),
    narration: (m.narration as string | null) ?? null,
    amount: fmt(money(String(m.amount))),
    method: String(m.method),
    score: m.score === null ? null : Number(m.score),
  });
  return {
    import: imp,
    rows: rows.map((r) => {
      const ms = byRow.get(r.id) ?? [];
      return {
        id: r.id,
        rowNumber: r.rowNumber,
        date: r.transactionDate,
        description: r.description,
        reference: r.referenceNumber,
        withdrawal: fmt(money(r.debit)),
        deposit: fmt(money(r.credit)),
        balance: r.balance === null ? null : fmt(money(r.balance)),
        status: r.matchStatus,
        ignoreReason: r.ignoreReason,
        locked: r.reconciliationId !== null,
        matches: ms.filter((m) => m.status === "confirmed").map(line),
        suggestions: ms.filter((m) => m.status === "suggested").map(line),
      };
    }),
  };
}

/**
 * Discards an import (wrong file, wrong account). Its rows stay for the audit trail but are no longer
 * used; confirmed matches on them are released. Not allowed once any row is in an approved reconciliation.
 */
export async function discardImport(input: { societyId: string; userId: string; importId: string; reason: string }) {
  const reason = input.reason?.trim();
  if (!reason || reason.length < 3) throw new AccountingError("Give a reason (at least 3 characters)", "REASON_REQUIRED", 400);
  const result = await db.transaction(async (tx) => {
    const [imp] = await tx
      .select()
      .from(bankStatementImports)
      .where(and(eq(bankStatementImports.societyId, input.societyId), eq(bankStatementImports.id, input.importId)))
      .limit(1);
    if (!imp) throw new AccountingError("Statement import not found", "NOT_FOUND", 404);
    await lockBankLedger(tx, input.societyId, imp.accountId);
    if (imp.status !== "active") throw new AccountingError("This import is already discarded", "INVALID_STATE", 409);
    const locked = await tx.execute(sql`
      SELECT 1 FROM bank_statement_transactions
      WHERE society_id = ${input.societyId} AND import_id = ${imp.id} AND reconciliation_id IS NOT NULL LIMIT 1`);
    if (locked.rows.length) {
      throw new AccountingError(
        "Rows of this statement are part of an approved reconciliation; reopen that reconciliation first",
        "IMPORT_LOCKED",
        409
      );
    }
    const rowIds = sql`SELECT id FROM bank_statement_transactions WHERE society_id = ${input.societyId} AND import_id = ${imp.id}`;
    await tx.execute(sql`
      DELETE FROM bank_statement_matches WHERE society_id = ${input.societyId} AND status = 'suggested'
        AND statement_transaction_id IN (${rowIds})`);
    const released = await tx.execute(sql`
      UPDATE bank_statement_matches SET removed_at = now(), removed_by_user_id = ${input.userId}
      WHERE society_id = ${input.societyId} AND status = 'confirmed' AND removed_at IS NULL
        AND statement_transaction_id IN (${rowIds})
      RETURNING id`);
    await tx.execute(sql`
      UPDATE bank_statement_transactions SET match_status = 'unmatched'
      WHERE society_id = ${input.societyId} AND import_id = ${imp.id} AND match_status <> 'ignored'`);
    const [row] = await tx
      .update(bankStatementImports)
      .set({ status: "discarded", discardedAt: new Date(), discardedByUserId: input.userId, discardReason: reason })
      .where(and(eq(bankStatementImports.societyId, input.societyId), eq(bankStatementImports.id, imp.id)))
      .returning();
    return { import: row, releasedMatches: released.rows.length };
  });
  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.userId,
    action: "bank.statement.discard",
    entityType: "bank_statement_imports",
    entityId: input.importId,
    metadata: { reason, releasedMatches: result.releasedMatches },
  });
  return result;
}

/** Download of the original statement file, as imported. */
export async function serveStatementFile(societyId: string, importId: string): Promise<Response> {
  const [imp] = await db
    .select()
    .from(bankStatementImports)
    .where(and(eq(bankStatementImports.societyId, societyId), eq(bankStatementImports.id, importId)))
    .limit(1);
  if (!imp?.fileObjectKey) throw new AccountingError("Statement file not found", "NOT_FOUND", 404);
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = new Uint8Array(await (await storage.download(imp.fileObjectKey)).arrayBuffer());
  } catch {
    throw new AccountingError("Statement file not found", "NOT_FOUND", 404);
  }
  const kind = sniffStatement(bytes);
  if (!kind) throw new AccountingError("Statement file not available", "NOT_FOUND", 404);
  const base = imp.fileName.replace(/\.[^.]*$/, "");
  return new Response(bytes, {
    headers: {
      "Content-Type": MIME[kind],
      "Content-Disposition": `attachment; filename="${base}.${kind}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

