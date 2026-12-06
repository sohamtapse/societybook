import { randomUUID } from "node:crypto";
import { and, asc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  accountingPeriods,
  chartOfAccounts,
  financialYears,
  flats,
  journalEntries,
  journalLines,
  societyFunds,
  vendors,
  voucherSequences,
} from "@/db/schema";
import { AccountingError } from "@/lib/accounting/errors";
import { fmt, money, parseMoney, sumMoney, ZERO } from "@/lib/accounting/money";
import { isValidIsoDate } from "@/lib/accounting/dates";
import type { DbOrTx, DbTx, SourceType } from "./types";
import { SOURCE_TYPES } from "./types";

export interface JournalLineInput {
  accountId: string;
  debit?: string | number;
  credit?: string | number;
  narration?: string;
  flatId?: string | null;
  vendorId?: string | null;
  fundId?: string | null;
}

export interface PostJournalInput {
  societyId: string;
  entryDate: string; // YYYY-MM-DD
  description: string;
  sourceType: SourceType;
  /** Source record id. Optional only for manual entries (defaults to the entry's own id). */
  sourceId?: string | null;
  /** Retry/webhook protection: same key + same content => same entry returned. */
  idempotencyKey: string;
  lines: JournalLineInput[];
  voucherSeries?: string;
  createdByUserId?: string | null;
  /** Set only by reverseJournalEntry: the entry being reversed. */
  reversedEntryId?: string | null;
}

export type PostedJournal = typeof journalEntries.$inferSelect & {
  lines: Array<typeof journalLines.$inferSelect>;
};

export interface PostJournalResult {
  entry: PostedJournal;
  /** true when the idempotency key had already been used with identical content. */
  idempotentReplay: boolean;
}

interface NormalisedLine {
  accountId: string;
  debit: string;
  credit: string;
  narration: string | null;
  flatId: string | null;
  vendorId: string | null;
  fundId: string | null;
}

/** Validates + normalises lines with exact decimal arithmetic. Pure (no DB). */
export function normaliseAndValidateLines(lines: JournalLineInput[]): {
  lines: NormalisedLine[];
  totalDebit: string;
  totalCredit: string;
} {
  if (!Array.isArray(lines) || lines.length < 2) {
    throw new AccountingError("A journal entry needs at least two lines", "TOO_FEW_LINES", 422);
  }
  if (lines.length > 500) {
    throw new AccountingError("A journal entry may have at most 500 lines", "TOO_MANY_LINES", 422);
  }
  const out: NormalisedLine[] = [];
  lines.forEach((l, i) => {
    const n = i + 1;
    const debit = parseMoney(l.debit ?? 0, `line ${n} debit`);
    const credit = parseMoney(l.credit ?? 0, `line ${n} credit`);
    if (debit.isNegative() || credit.isNegative()) {
      throw new AccountingError(`Line ${n}: debit/credit cannot be negative`, "NEGATIVE_AMOUNT", 422);
    }
    if (debit.gt(0) && credit.gt(0)) {
      throw new AccountingError(
        `Line ${n}: a line cannot have both debit and credit`,
        "BOTH_SIDES",
        422
      );
    }
    if (debit.isZero() && credit.isZero()) {
      throw new AccountingError(`Line ${n}: amount must be greater than zero`, "ZERO_LINE", 422);
    }
    if (!l.accountId) {
      throw new AccountingError(`Line ${n}: accountId is required`, "MISSING_ACCOUNT", 422);
    }
    out.push({
      accountId: l.accountId,
      debit: fmt(debit),
      credit: fmt(credit),
      narration: l.narration?.trim() ? l.narration.trim().slice(0, 500) : null,
      flatId: l.flatId ?? null,
      vendorId: l.vendorId ?? null,
      fundId: l.fundId ?? null,
    });
  });
  const totalDebit = sumMoney(out.map((l) => money(l.debit)));
  const totalCredit = sumMoney(out.map((l) => money(l.credit)));
  if (!totalDebit.equals(totalCredit)) {
    throw new AccountingError(
      `Journal entry is unbalanced: debit ${fmt(totalDebit)} ≠ credit ${fmt(totalCredit)}`,
      "UNBALANCED",
      422
    );
  }
  if (totalDebit.lte(ZERO)) {
    throw new AccountingError("Journal entry total must be greater than zero", "ZERO_ENTRY", 422);
  }
  return { lines: out, totalDebit: fmt(totalDebit), totalCredit: fmt(totalCredit) };
}

function fingerprint(
  entryDate: string,
  sourceType: string,
  lines: Array<{
    accountId: string;
    debit: string;
    credit: string;
    flatId: string | null;
    vendorId: string | null;
    fundId: string | null;
  }>
): string {
  return JSON.stringify([
    entryDate,
    sourceType,
    lines.map((l) => [
      l.accountId,
      fmt(money(l.debit)),
      fmt(money(l.credit)),
      l.flatId ?? null,
      l.vendorId ?? null,
      l.fundId ?? null,
    ]),
  ]);
}

export async function loadJournalEntry(
  conn: DbOrTx,
  societyId: string,
  entryId: string
): Promise<PostedJournal | null> {
  const [entry] = await conn
    .select()
    .from(journalEntries)
    .where(and(eq(journalEntries.societyId, societyId), eq(journalEntries.id, entryId)))
    .limit(1);
  if (!entry) return null;
  const lines = await conn
    .select()
    .from(journalLines)
    .where(and(eq(journalLines.societyId, societyId), eq(journalLines.journalEntryId, entryId)))
    .orderBy(asc(journalLines.lineNumber));
  return { ...entry, lines };
}

async function postInTx(tx: DbTx, input: PostJournalInput): Promise<PostJournalResult> {
  const { societyId } = input;

  // ---- 1. static validation ------------------------------------------------
  if (!isValidIsoDate(input.entryDate)) {
    throw new AccountingError("entryDate must be a valid YYYY-MM-DD date", "INVALID_DATE", 400);
  }
  if (!SOURCE_TYPES.includes(input.sourceType)) {
    throw new AccountingError(`Unknown sourceType '${input.sourceType}'`, "INVALID_SOURCE", 400);
  }
  const description = input.description?.trim();
  if (!description) {
    throw new AccountingError("description is required", "MISSING_DESCRIPTION", 400);
  }
  const idemKey = input.idempotencyKey?.trim();
  if (!idemKey || idemKey.length > 128) {
    throw new AccountingError("idempotencyKey is required (max 128 chars)", "MISSING_IDEMPOTENCY", 400);
  }
  const series = (input.voucherSeries ?? "JV").trim().toUpperCase();
  if (!/^[A-Z0-9]{1,16}$/.test(series)) {
    throw new AccountingError("Invalid voucher series", "INVALID_SERIES", 400);
  }
  if (input.sourceType !== "manual" && !input.sourceId) {
    throw new AccountingError(
      `sourceId is required for sourceType '${input.sourceType}'`,
      "MISSING_SOURCE_ID",
      400
    );
  }
  const norm = normaliseAndValidateLines(input.lines);

  // ---- 2. idempotency (serialised per key with an advisory lock) -----------
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${societyId + ":" + idemKey}, 0))`
  );
  const [existing] = await tx
    .select({ id: journalEntries.id })
    .from(journalEntries)
    .where(and(eq(journalEntries.societyId, societyId), eq(journalEntries.idempotencyKey, idemKey)))
    .limit(1);
  if (existing) {
    const prior = (await loadJournalEntry(tx, societyId, existing.id))!;
    const same =
      fingerprint(prior.entryDate, prior.sourceType, prior.lines) ===
      fingerprint(input.entryDate, input.sourceType, norm.lines);
    if (!same) {
      throw new AccountingError(
        "idempotencyKey was already used for a different journal entry",
        "IDEMPOTENCY_CONFLICT",
        409
      );
    }
    return { entry: prior, idempotentReplay: true };
  }

  // ---- 3. financial year + period ------------------------------------------
  const [fy] = await tx
    .select()
    .from(financialYears)
    .where(
      and(
        eq(financialYears.societyId, societyId),
        lte(financialYears.startDate, input.entryDate),
        gte(financialYears.endDate, input.entryDate)
      )
    )
    .limit(1);
  if (!fy) {
    throw new AccountingError(
      `No financial year covers ${input.entryDate}. Create the financial year first`,
      "NO_FINANCIAL_YEAR",
      422
    );
  }
  if (fy.status !== "open" && fy.status !== "closing") {
    throw new AccountingError(`Financial year ${fy.label} is closed`, "FY_CLOSED", 422);
  }
  const [period] = await tx
    .select()
    .from(accountingPeriods)
    .where(
      and(
        eq(accountingPeriods.societyId, societyId),
        eq(accountingPeriods.financialYearId, fy.id),
        lte(accountingPeriods.startDate, input.entryDate),
        gte(accountingPeriods.endDate, input.entryDate)
      )
    )
    .limit(1);
  if (!period) {
    throw new AccountingError(`No accounting period covers ${input.entryDate}`, "NO_PERIOD", 422);
  }
  if (period.isLocked) {
    throw new AccountingError(
      `Accounting period ${period.name} is locked; posting is not allowed`,
      "PERIOD_LOCKED",
      422
    );
  }

  // ---- 4. accounts + dimensions (friendly errors; DB triggers/FKs back this up) ----
  const accountIds = [...new Set(norm.lines.map((l) => l.accountId))];
  const accounts = await tx
    .select()
    .from(chartOfAccounts)
    .where(and(eq(chartOfAccounts.societyId, societyId), inArray(chartOfAccounts.id, accountIds)));
  const accMap = new Map(accounts.map((a) => [a.id, a]));

  norm.lines.forEach((l, i) => {
    const n = i + 1;
    const acc = accMap.get(l.accountId);
    if (!acc) throw new AccountingError(`Line ${n}: account not found in this society`, "ACCOUNT_NOT_FOUND", 422);
    if (acc.isGroup) throw new AccountingError(`Line ${n}: cannot post to group account ${acc.code}`, "GROUP_ACCOUNT", 422);
    if (!acc.isActive) throw new AccountingError(`Line ${n}: account ${acc.code} is inactive`, "ACCOUNT_INACTIVE", 422);
    if (acc.requiresFlat && !l.flatId) throw new AccountingError(`Line ${n}: account ${acc.code} requires a flat`, "DIMENSION_REQUIRED", 422);
    if (acc.requiresVendor && !l.vendorId) throw new AccountingError(`Line ${n}: account ${acc.code} requires a vendor`, "DIMENSION_REQUIRED", 422);
    if (acc.requiresFund && !l.fundId) throw new AccountingError(`Line ${n}: account ${acc.code} requires a fund`, "DIMENSION_REQUIRED", 422);
  });

  const checkDim = async (
    ids: Array<string | null>,
    table: typeof flats | typeof vendors | typeof societyFunds,
    label: string
  ) => {
    const uniq = [...new Set(ids.filter((x): x is string => !!x))];
    if (uniq.length === 0) return;
    const rows = await tx
      .select({ id: table.id })
      .from(table)
      .where(and(eq(table.societyId, societyId), inArray(table.id, uniq)));
    if (rows.length !== uniq.length) {
      throw new AccountingError(`Unknown ${label} for this society`, "DIMENSION_NOT_FOUND", 422);
    }
  };
  await checkDim(norm.lines.map((l) => l.flatId), flats, "flat");
  await checkDim(norm.lines.map((l) => l.vendorId), vendors, "vendor");
  await checkDim(norm.lines.map((l) => l.fundId), societyFunds, "fund");

  // ---- 5. voucher number (row-locked counter => no duplicates under concurrency) ----
  const [seq] = await tx
    .insert(voucherSequences)
    .values({ societyId, financialYearId: fy.id, series, lastNumber: 1 })
    .onConflictDoUpdate({
      target: [voucherSequences.societyId, voucherSequences.financialYearId, voucherSequences.series],
      set: { lastNumber: sql`${voucherSequences.lastNumber} + 1` },
    })
    .returning({ lastNumber: voucherSequences.lastNumber });
  const voucherNumber = `${series}/${fy.label}/${String(seq.lastNumber).padStart(5, "0")}`;

  // ---- 6. insert header + lines atomically (caller owns the transaction) ----
  const entryId = randomUUID();
  const [entry] = await tx
    .insert(journalEntries)
    .values({
      id: entryId,
      societyId,
      financialYearId: fy.id,
      accountingPeriodId: period.id,
      voucherSeries: series,
      voucherNumber,
      entryDate: input.entryDate,
      description: description.slice(0, 2000),
      sourceType: input.sourceType,
      sourceId: input.sourceId ?? entryId,
      idempotencyKey: idemKey,
      status: "posted",
      reversedEntryId: input.reversedEntryId ?? null,
      createdByUserId: input.createdByUserId ?? null,
    })
    .returning();

  const lineRows = await tx
    .insert(journalLines)
    .values(
      norm.lines.map((l, i) => ({
        societyId,
        journalEntryId: entry.id,
        lineNumber: i + 1,
        accountId: l.accountId,
        entryDate: input.entryDate,
        debit: l.debit,
        credit: l.credit,
        narration: l.narration,
        flatId: l.flatId,
        vendorId: l.vendorId,
        fundId: l.fundId,
      }))
    )
    .returning();
  lineRows.sort((a, b) => a.lineNumber - b.lineNumber);

  return { entry: { ...entry, lines: lineRows }, idempotentReplay: false };
}

/**
 * THE central posting service. Every journal entry in the system must be created here.
 * - validates balance with exact decimals, accounts, dimensions, FY/period/lock state
 * - assigns a unique voucher number
 * - header + lines are written in ONE transaction (pass `tx` to join a caller's transaction,
 *   e.g. payment approval + receipt + journal must commit or roll back together)
 * - idempotent on (society, idempotencyKey)
 */
export async function postJournalEntry(
  input: PostJournalInput,
  tx?: DbTx
): Promise<PostJournalResult> {
  if (tx) return postInTx(tx, input);
  return db.transaction((t) => postInTx(t, input));
}

export interface ReverseJournalInput {
  societyId: string;
  entryId: string;
  /** Defaults to the original entry date. Must be >= original date, in an open period. */
  reversalDate?: string;
  reason: string;
  userId?: string | null;
}

async function reverseInTx(tx: DbTx, input: ReverseJournalInput): Promise<PostJournalResult> {
  const reason = input.reason?.trim();
  if (!reason) throw new AccountingError("A reason is required to reverse an entry", "REASON_REQUIRED", 400);

  // lock the original row so concurrent reversals serialise
  const locked = await tx.execute(
    sql`SELECT id FROM journal_entries WHERE society_id = ${input.societyId} AND id = ${input.entryId} FOR UPDATE`
  );
  if (locked.rows.length === 0) {
    throw new AccountingError("Journal entry not found", "NOT_FOUND", 404);
  }
  const original = (await loadJournalEntry(tx, input.societyId, input.entryId))!;

  if (original.status === "reversed") {
    throw new AccountingError("Journal entry has already been reversed", "ALREADY_REVERSED", 409);
  }
  if (original.status !== "posted") {
    throw new AccountingError("Only posted entries can be reversed", "NOT_POSTED", 422);
  }
  if (original.sourceType === "reversal") {
    throw new AccountingError(
      "A reversal entry cannot itself be reversed; post a fresh correcting entry instead",
      "REVERSAL_OF_REVERSAL",
      422
    );
  }
  const reversalDate = input.reversalDate ?? original.entryDate;
  if (!isValidIsoDate(reversalDate)) {
    throw new AccountingError("reversalDate must be a valid YYYY-MM-DD date", "INVALID_DATE", 400);
  }
  if (reversalDate < original.entryDate) {
    throw new AccountingError("reversalDate cannot be earlier than the original entry date", "INVALID_DATE", 422);
  }

  const result = await postInTx(tx, {
    societyId: input.societyId,
    entryDate: reversalDate,
    description: `Reversal of ${original.voucherNumber}: ${reason}`,
    sourceType: "reversal",
    sourceId: original.id,
    idempotencyKey: `reversal:${original.id}`,
    voucherSeries: original.voucherSeries,
    reversedEntryId: original.id,
    createdByUserId: input.userId ?? null,
    lines: original.lines.map((l) => ({
      accountId: l.accountId,
      // swap sides; dimensions are carried over unchanged
      debit: l.credit,
      credit: l.debit,
      narration: `Reversal: ${l.narration ?? original.description}`.slice(0, 500),
      flatId: l.flatId,
      vendorId: l.vendorId,
      fundId: l.fundId,
    })),
  });

  await tx
    .update(journalEntries)
    .set({ status: "reversed" })
    .where(and(eq(journalEntries.societyId, input.societyId), eq(journalEntries.id, original.id)));

  return result;
}

/** Creates an exact mirror entry (same dimensions, swapped sides) and marks the original 'reversed'. */
export async function reverseJournalEntry(
  input: ReverseJournalInput,
  tx?: DbTx
): Promise<PostJournalResult> {
  if (tx) return reverseInTx(tx, input);
  return db.transaction((t) => reverseInTx(t, input));
}
