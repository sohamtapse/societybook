import { sql } from "drizzle-orm";
import { db } from "@/db";
import { AccountingError } from "@/lib/accounting/errors";
import type { DbOrTx, DbTx } from "@/lib/services/accounting/types";

export type Conn = DbOrTx;

/** The bank ledger being reconciled: must exist and be marked as a bank ledger. */
export async function getBankLedger(conn: Conn, societyId: string, accountId: string) {
  const res = await conn.execute(sql`
    SELECT id, code, name, cash_bank_type, is_active FROM chart_of_accounts
    WHERE society_id = ${societyId} AND id = ${accountId}`);
  const a = res.rows[0] as { id: string; code: string; name: string; cash_bank_type: string | null; is_active: boolean } | undefined;
  if (!a) throw new AccountingError("Bank ledger not found", "NOT_FOUND", 404);
  if (a.cash_bank_type !== "bank") {
    throw new AccountingError(`${a.name} is not marked as a bank ledger`, "NOT_A_BANK_LEDGER", 422);
  }
  return { id: a.id, code: a.code, name: a.name, isActive: a.is_active };
}

/** Serialises every reconciliation change on one bank ledger (imports, matching, approval). */
export async function lockBankLedger(tx: DbTx, societyId: string, accountId: string) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`bankrec:${societyId}:${accountId}`}, 0))`);
}

/**
 * Re-derives the review status of statement rows that are neither matched nor ignored, from their
 * remaining suggestions: none = unmatched, one = suggested, several = ambiguous.
 */
export async function refreshRowStatuses(tx: DbTx, societyId: string, rowIds: string[]) {
  if (!rowIds.length) return;
  await tx.execute(sql`
    UPDATE bank_statement_transactions t SET match_status = CASE
        WHEN s.n = 0 THEN 'unmatched' WHEN s.n = 1 THEN 'suggested' ELSE 'ambiguous' END
    FROM (
      SELECT t2.id, (SELECT COUNT(*) FROM bank_statement_matches m
                      WHERE m.society_id = t2.society_id AND m.statement_transaction_id = t2.id
                        AND m.status = 'suggested')::int AS n
      FROM bank_statement_transactions t2
      WHERE t2.society_id = ${societyId} AND t2.id IN (${sql.join(rowIds.map((i) => sql`${i}`), sql`, `)})
    ) s
    WHERE t.society_id = ${societyId} AND t.id = s.id AND t.match_status IN ('unmatched','suggested','ambiguous')`);
}

export async function inTx<T>(fn: (tx: DbTx) => Promise<T>): Promise<T> {
  return db.transaction(fn);
}
