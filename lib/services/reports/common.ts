import { sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { AccountingError } from "@/lib/accounting/errors";
import { isValidIsoDate } from "@/lib/accounting/dates";
import { money } from "@/lib/accounting/money";

/** Entries that count in every report: posted, and reversed ones (their mirror reversal nets them to zero). */
export const COUNTED = sql`('posted','reversed')`;

export type Row = Record<string, unknown>;
export async function q(query: SQL): Promise<Row[]> {
  return (await db.execute(query)).rows as Row[];
}

export const m = (v: unknown) => money(String(v ?? "0"));

export function assertDate(v: string | undefined | null, name: string) {
  if (v && !isValidIsoDate(v)) throw new AccountingError(`${name} must be a valid YYYY-MM-DD date`, "INVALID_DATE", 400);
}

export function assertRange(from: string | undefined, to: string) {
  assertDate(from, "from");
  assertDate(to, "to");
  if (from && from > to) throw new AccountingError("from must be on or before to", "INVALID_RANGE", 400);
}

/**
 * Lateral join giving each journal entry its external reference (UTR / cheque no. / gateway id /
 * vendor payment reference / fund movement reference), looked up from the record that created it.
 * Use as `LEFT JOIN LATERAL (${entryReference(sql`e`)}) ref ON true` and select `ref.reference`.
 */
export function entryReference(e: SQL) {
  return sql`
    SELECT COALESCE(
      (SELECT COALESCE(NULLIF(p.utr_reference, ''), NULLIF(p.cheque_number, ''), p.gateway_payment_id)
         FROM payments p WHERE ${e}.source_type = 'payment_receipt' AND p.society_id = ${e}.society_id AND p.id = ${e}.source_id),
      (SELECT vp.reference FROM vendor_payments vp
        WHERE ${e}.source_type = 'vendor_payment' AND vp.society_id = ${e}.society_id AND vp.id = ${e}.source_id),
      (SELECT b.payment_reference FROM bills b
        WHERE ${e}.source_type = 'bill' AND b.society_id = ${e}.society_id AND b.id = ${e}.source_id),
      (SELECT ft.reference FROM fund_transactions ft
        WHERE ${e}.source_type = 'fund_transaction' AND ft.society_id = ${e}.society_id AND ft.id = ${e}.source_id),
      (SELECT bst.reference_number FROM bank_statement_transactions bst
        WHERE ${e}.source_type = 'bank_adjustment' AND bst.society_id = ${e}.society_id AND bst.id = ${e}.source_id)
    ) AS reference`;
}

/** Society identity printed on every exported report. */
export async function societyIdentity(societyId: string) {
  const [s] = await q(sql`
    SELECT name, code, registration_number, address_line1, address_line2, city, state, pincode
    FROM societies WHERE id = ${societyId}`);
  if (!s) throw new AccountingError("Society not found", "NOT_FOUND", 404);
  const address = [s.address_line1, s.address_line2, s.city, s.state, s.pincode].filter(Boolean).join(", ");
  return {
    name: String(s.name),
    code: String(s.code),
    registrationNumber: (s.registration_number as string | null) ?? null,
    address: address || null,
  };
}

/** The financial year containing `date` (if any). */
export async function financialYearOf(societyId: string, date: string) {
  const [fy] = await q(sql`
    SELECT id, label, start_date::text AS start_date, end_date::text AS end_date FROM financial_years
    WHERE society_id = ${societyId} AND start_date <= ${date} AND end_date >= ${date} LIMIT 1`);
  return fy
    ? { id: String(fy.id), label: String(fy.label), startDate: String(fy.start_date), endDate: String(fy.end_date) }
    : null;
}

/**
 * Year-end closing entries (and reversals of them, made when a year is reopened) move the year's
 * income and expenditure into General Reserve. They are dated on the last day of the year, so a
 * report "as on" that day would otherwise show every income and expense ledger at nil.
 *
 * Rule: a closing entry takes effect AFTER the day it is dated. A report as on the year-end date
 * (trial balance, balance sheet) shows the year's income and expenditure; a report as on any later
 * date sees them closed into reserves. Income & expenditure and expense reports for a period never
 * count closing entries (pass a cutoff of "0001-01-01").
 *
 * `e` is the journal_entries alias, `cutoff` the as-on date: closing entries dated on or after it
 * are left out.
 */
export function isClosingEntry(e: SQL) {
  return sql`(${e}.source_type = 'year_closing' OR (${e}.source_type = 'reversal' AND EXISTS (
    SELECT 1 FROM journal_entries ce WHERE ce.society_id = ${e}.society_id AND ce.id = ${e}.reversed_entry_id
      AND ce.source_type = 'year_closing')))`;
}

export function excludeClosingFrom(e: SQL, cutoff: string) {
  return sql`NOT (${isClosingEntry(e)} AND ${e}.entry_date >= ${cutoff})`;
}

/** For period reports of income / expenditure: closing entries never count. */
export const ALWAYS = "0001-01-01";
