import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  financialYears,
  journalEntries,
  societyFunds,
} from "@/db/schema";
import { AccountingError } from "@/lib/accounting/errors";
import { fmt, parseMoney, sumMoney } from "@/lib/accounting/money";
import { logSocietyAction } from "@/lib/audit";
import { getSystemAccount } from "./chart-of-accounts";
import { postJournalEntry, type JournalLineInput } from "./posting";
import { carriedForwardInto } from "@/lib/services/closing/year-closing";

export interface OpeningBalanceInput {
  societyId: string;
  financialYearId: string;
  userId: string;
  /** Generic opening lines (bank, cash, share capital, ...). Dimensions required by the account must be supplied. */
  lines?: Array<{
    accountId: string;
    debit?: string;
    credit?: string;
    flatId?: string;
    vendorId?: string;
    fundId?: string;
    narration?: string;
  }>;
  /** Flat-wise opening dues -> Dr Maintenance Receivable (flat_id). */
  flatDues?: Array<{ flatId: string; amount: string }>;
  /** Flat-wise opening advances/credits -> Cr Member Advances (flat_id). */
  flatAdvances?: Array<{ flatId: string; amount: string }>;
  /** Vendor-wise opening payables -> Cr Sundry Creditors (vendor_id). */
  vendorPayables?: Array<{ vendorId: string; amount: string }>;
  /** Fund-wise opening balances -> Cr the fund's control account (fund_id). */
  fundBalances?: Array<{ fundId: string; amount: string }>;
  /**
   * When true, any remaining Dr/Cr difference is posted to the 'Opening Balance Adjustment'
   * equity account instead of rejecting the entry. The difference is returned so it can be reviewed.
   */
  autoBalance?: boolean;
}

/**
 * Posts the opening-balance journal for a financial year (dated on its first day).
 * Only one ACTIVE opening entry per financial year; to correct it, reverse it and post again.
 */
export async function postOpeningBalances(input: OpeningBalanceInput) {
  const result = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"opening:" + input.financialYearId}, 0))`);

    const [fy] = await tx
      .select()
      .from(financialYears)
      .where(and(eq(financialYears.societyId, input.societyId), eq(financialYears.id, input.financialYearId)))
      .limit(1);
    if (!fy) throw new AccountingError("Financial year not found", "NOT_FOUND", 404);
    if (fy.status === "closed") {
      throw new AccountingError(`${fy.label} is closed`, "FY_CLOSED", 422);
    }
    // When the previous year was closed here, its balances ARE this year's opening balances (the
    // ledger is cumulative). Entering them again would count them twice.
    const carried = await carriedForwardInto(tx, input.societyId, fy);
    if (carried) {
      throw new AccountingError(
        `Opening balances of ${fy.label} are carried forward from closing ${carried.fromYear}. Post any correction as a journal entry instead`,
        "OPENING_CARRIED_FORWARD",
        409
      );
    }

    const prior = await tx
      .select({ id: journalEntries.id, status: journalEntries.status })
      .from(journalEntries)
      .where(
        and(
          eq(journalEntries.societyId, input.societyId),
          eq(journalEntries.sourceType, "opening_balance"),
          eq(journalEntries.sourceId, fy.id)
        )
      );
    if (prior.some((p) => p.status === "posted")) {
      throw new AccountingError(
        "Opening balances are already posted for this financial year. Reverse the existing entry to post again",
        "OPENING_EXISTS",
        409
      );
    }

    const lines: JournalLineInput[] = [];
    for (const l of input.lines ?? []) lines.push({ ...l, narration: l.narration ?? "Opening balance" });

    if (input.flatDues?.length) {
      const acc = await getSystemAccount(tx, input.societyId, "maintenance_receivable");
      for (const d of input.flatDues) {
        lines.push({ accountId: acc.id, debit: d.amount, flatId: d.flatId, narration: "Opening dues" });
      }
    }
    if (input.flatAdvances?.length) {
      const acc = await getSystemAccount(tx, input.societyId, "member_advances");
      for (const d of input.flatAdvances) {
        lines.push({ accountId: acc.id, credit: d.amount, flatId: d.flatId, narration: "Opening advance" });
      }
    }
    if (input.vendorPayables?.length) {
      const acc = await getSystemAccount(tx, input.societyId, "sundry_creditors");
      for (const d of input.vendorPayables) {
        lines.push({ accountId: acc.id, credit: d.amount, vendorId: d.vendorId, narration: "Opening payable" });
      }
    }
    if (input.fundBalances?.length) {
      for (const d of input.fundBalances) {
        const [fund] = await tx
          .select()
          .from(societyFunds)
          .where(and(eq(societyFunds.societyId, input.societyId), eq(societyFunds.id, d.fundId)))
          .limit(1);
        if (!fund) throw new AccountingError("Fund not found for opening balance", "FUND_NOT_FOUND", 422);
        if (!fund.controlAccountId) {
          throw new AccountingError(`Fund ${fund.code} has no control account`, "FUND_NO_ACCOUNT", 422);
        }
        lines.push({
          accountId: fund.controlAccountId,
          credit: d.amount,
          fundId: fund.id,
          narration: `Opening fund balance - ${fund.name}`,
        });
      }
    }
    if (lines.length === 0) {
      throw new AccountingError("No opening balance lines supplied", "EMPTY", 400);
    }

    // exact balance computation (service re-validates; this is only for autoBalance)
    const dr = sumMoney(lines.map((l) => parseMoney(l.debit ?? 0)));
    const cr = sumMoney(lines.map((l) => parseMoney(l.credit ?? 0)));
    const diff = dr.minus(cr);
    let adjustment: string | null = null;
    if (!diff.isZero()) {
      if (!input.autoBalance) {
        throw new AccountingError(
          `Opening balances do not balance: debit ${fmt(dr)} ≠ credit ${fmt(cr)} (difference ${fmt(diff.abs())}). ` +
            `Fix the figures or enable autoBalance to post the difference to Opening Balance Adjustment`,
          "UNBALANCED",
          422
        );
      }
      const adj = await getSystemAccount(tx, input.societyId, "opening_balance_adjustment");
      lines.push(
        diff.gt(0)
          ? { accountId: adj.id, credit: fmt(diff), narration: "Opening balance difference" }
          : { accountId: adj.id, debit: fmt(diff.abs()), narration: "Opening balance difference" }
      );
      adjustment = `${fmt(diff.abs())} ${diff.gt(0) ? "Cr" : "Dr"}`;
    }

    const attempt = prior.length + 1;
    const posted = await postJournalEntry(
      {
        societyId: input.societyId,
        entryDate: fy.startDate,
        description: `Opening balances for ${fy.label}`,
        sourceType: "opening_balance",
        sourceId: fy.id,
        idempotencyKey: `opening:${fy.id}:${attempt}`,
        voucherSeries: "OB",
        createdByUserId: input.userId,
        lines,
      },
      tx
    );
    return { ...posted, adjustment };
  });

  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.userId,
    action: "accounting.opening_balances.post",
    entityType: "journal_entries",
    entityId: result.entry.id,
    metadata: { voucher: result.entry.voucherNumber, adjustment: result.adjustment },
  });
  return result;
}

