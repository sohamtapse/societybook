import { and, asc, desc, eq, gte, inArray, isNull, lte, ne, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import {
  attachments,
  bills,
  chartOfAccounts,
  journalEntries,
  societyFunds,
  vendorPaymentAllocations,
  vendorPayments,
  vendors,
} from "@/db/schema";
import { AccountingError, isUniqueViolation } from "@/lib/accounting/errors";
import { fmt, money } from "@/lib/accounting/money";
import { isValidIsoDate } from "@/lib/accounting/dates";
import { logSocietyAction } from "@/lib/audit";
import { postJournalEntry, reverseJournalEntry, type JournalLineInput } from "@/lib/services/accounting/posting";
import type { DbOrTx, DbTx } from "@/lib/services/accounting/types";
import {
  docNumber,
  getOpenFinancialYear,
  reserveNumbers,
  todayIst,
} from "@/lib/services/collections/common";
import {
  assertDebitAccount,
  assertPastOrToday,
  cleanText,
  fundBalance,
  getExpenseSystemAccounts,
  isMakerCheckerOn,
  lockRows,
  nonNegativeAmount,
  PAYMENT_MODES,
  resolvePaidFromAccount,
  type ExpensePaymentMode,
} from "./common";

export type Bill = typeof bills.$inferSelect;
export type BillType = "vendor_bill" | "direct_expense";
export type BillStatus =
  | "draft"
  | "pending_approval"
  | "approved"
  | "partially_paid"
  | "paid"
  | "rejected"
  | "cancelled";

export const POSTED_STATUSES: BillStatus[] = ["approved", "partially_paid", "paid"];
const EDITABLE_STATUSES: BillStatus[] = ["draft", "rejected"];

/** Journal voucher series and document-number series used by expenses. */
export const SERIES = {
  billVoucher: "PUR", // vendor bill: Dr Expense / Cr Sundry Creditors
  expenseVoucher: "EXP", // direct expense: Dr Expense / Cr Cash/Bank
  billDoc: "EXPDOC", // voucher_sequences key for bill reference numbers (never a journal series)
  billPrefix: "EXP",
} as const;

export interface BillInput {
  billType: BillType;
  vendorId?: string | null;
  expenseAccountId?: string | null;
  fundId?: string | null;
  billNumber?: string | null;
  billDate: string;
  dueDate?: string | null;
  amount: string | number;
  taxAmount?: string | number | null;
  description?: string | null;
  // direct_expense
  paymentMode?: ExpensePaymentMode | null;
  paidFromAccountId?: string | null;
  paymentReference?: string | null;
}

async function lockBill(tx: DbTx, societyId: string, billId: string): Promise<Bill> {
  await lockRows(tx, "bills", societyId, [billId]);
  const [b] = await tx
    .select()
    .from(bills)
    .where(and(eq(bills.societyId, societyId), eq(bills.id, billId)))
    .limit(1);
  if (!b) throw new AccountingError("Bill not found", "NOT_FOUND", 404);
  return b;
}

/** Validates a full bill definition and returns the normalised column values. */
async function normaliseBill(conn: DbOrTx, societyId: string, input: BillInput) {
  if (input.billType !== "vendor_bill" && input.billType !== "direct_expense") {
    throw new AccountingError("billType must be vendor_bill or direct_expense", "INVALID_BILL", 400);
  }
  assertPastOrToday(input.billDate, "billDate");
  const dueDate = input.dueDate || null;
  if (dueDate) {
    if (!isValidIsoDate(dueDate)) throw new AccountingError("dueDate must be YYYY-MM-DD", "INVALID_DATE", 400);
    if (dueDate < input.billDate) throw new AccountingError("dueDate cannot be before billDate", "INVALID_DATE", 400);
  }

  let vendor: typeof vendors.$inferSelect | null = null;
  if (input.vendorId) {
    const [v] = await conn
      .select()
      .from(vendors)
      .where(and(eq(vendors.societyId, societyId), eq(vendors.id, input.vendorId)))
      .limit(1);
    if (!v) throw new AccountingError("Vendor not found in this society", "VENDOR_NOT_FOUND", 422);
    if (!v.isActive) throw new AccountingError(`Vendor ${v.name} is inactive`, "VENDOR_INACTIVE", 422);
    vendor = v;
  } else if (input.billType === "vendor_bill") {
    throw new AccountingError("A vendor bill needs a vendor", "VENDOR_REQUIRED", 400);
  }

  const expenseAccountId = input.expenseAccountId || vendor?.defaultAccountId || null;
  if (!expenseAccountId) {
    throw new AccountingError("Choose the expense account (category) for this bill", "ACCOUNT_REQUIRED", 400);
  }
  const debit = await assertDebitAccount(conn, societyId, expenseAccountId, input.fundId);

  const amount = nonNegativeAmount(input.amount, "amount");
  const tax = nonNegativeAmount(input.taxAmount ?? 0, "taxAmount");
  const total = amount.plus(tax);
  if (total.lte(0)) throw new AccountingError("Bill total must be greater than zero", "INVALID_AMOUNT", 400);
  nonNegativeAmount(fmt(total), "total");

  let paymentMode: ExpensePaymentMode | null = null;
  let paidFromAccountId: string | null = null;
  let paymentReference: string | null = null;
  if (input.billType === "direct_expense") {
    if (!input.paymentMode || !PAYMENT_MODES.includes(input.paymentMode)) {
      throw new AccountingError(`paymentMode must be one of ${PAYMENT_MODES.join(", ")}`, "INVALID_PAYMENT_MODE", 400);
    }
    paymentMode = input.paymentMode;
    const sys = await getExpenseSystemAccounts(conn, societyId);
    paidFromAccountId = await resolvePaidFromAccount(conn, societyId, paymentMode, sys, input.paidFromAccountId);
    if (paidFromAccountId === debit.account.id) {
      throw new AccountingError("Expense account and paid-from account must differ", "INVALID_ACCOUNT", 422);
    }
    paymentReference = cleanText(input.paymentReference, 64);
  } else if (input.paymentMode || input.paidFromAccountId || input.paymentReference) {
    throw new AccountingError(
      "Payment details belong to direct expenses; pay a vendor bill with a vendor payment",
      "INVALID_BILL",
      400
    );
  }

  return {
    billType: input.billType,
    vendorId: vendor?.id ?? null,
    expenseAccountId: debit.account.id,
    fundId: debit.fundId,
    billNumber: cleanText(input.billNumber, 64),
    billDate: input.billDate,
    dueDate,
    amount: fmt(amount),
    taxAmount: fmt(tax),
    totalAmount: fmt(total),
    description: cleanText(input.description, 2000),
    paymentMode,
    paidFromAccountId,
    paymentReference,
  };
}

async function assertInvoiceNumberFree(
  conn: DbOrTx,
  societyId: string,
  vendorId: string | null,
  billNumber: string | null,
  exceptBillId?: string
) {
  if (!vendorId || !billNumber) return;
  const where: SQL[] = [
    eq(bills.societyId, societyId),
    eq(bills.vendorId, vendorId),
    sql`upper(${bills.billNumber}) = upper(${billNumber})`,
    ne(bills.status, "cancelled"),
  ];
  if (exceptBillId) where.push(ne(bills.id, exceptBillId));
  const [dup] = await conn.select({ id: bills.id }).from(bills).where(and(...where)).limit(1);
  if (dup) {
    throw new AccountingError(`Invoice ${billNumber} of this vendor is already entered`, "DUPLICATE_INVOICE", 409);
  }
}

// ---------------------------------------------------------------------------------------------
// Draft lifecycle: create / edit / delete / submit
// ---------------------------------------------------------------------------------------------

export async function createBill(
  input: BillInput & { societyId: string; userId: string; submit?: boolean; idempotencyKey?: string | null }
): Promise<{ bill: Bill; replay: boolean }> {
  const key = cleanText(input.idempotencyKey, 128);
  if (key) {
    const [prior] = await db
      .select()
      .from(bills)
      .where(and(eq(bills.societyId, input.societyId), eq(bills.idempotencyKey, key)))
      .limit(1);
    if (prior) return { bill: prior, replay: true };
  }
  const values = await normaliseBill(db, input.societyId, input);
  await assertInvoiceNumberFree(db, input.societyId, values.vendorId, values.billNumber);
  let bill: Bill;
  try {
    [bill] = await db
      .insert(bills)
      .values({
        ...values,
        societyId: input.societyId,
        status: input.submit ? "pending_approval" : "draft",
        submittedAt: input.submit ? new Date() : null,
        createdByUserId: input.userId,
        idempotencyKey: key,
      })
      .returning();
  } catch (e) {
    if (key && isUniqueViolation(e, "bills_idempotency_uq")) {
      const [prior] = await db
        .select()
        .from(bills)
        .where(and(eq(bills.societyId, input.societyId), eq(bills.idempotencyKey, key)))
        .limit(1);
      if (prior) return { bill: prior, replay: true };
    }
    if (isUniqueViolation(e, "bills_vendor_invoice_uq")) {
      throw new AccountingError(`Invoice ${values.billNumber} of this vendor is already entered`, "DUPLICATE_INVOICE", 409);
    }
    throw e;
  }
  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.userId,
    action: input.submit ? "expenses.bill.create_submit" : "expenses.bill.create",
    entityType: "bills",
    entityId: bill.id,
    metadata: { billType: bill.billType, total: bill.totalAmount, vendorId: bill.vendorId },
  });
  return { bill, replay: false };
}

/** Edits a draft or rejected bill (a rejected bill goes back to draft). Fields not given are kept. */
export async function updateBill(
  input: Partial<BillInput> & { societyId: string; userId: string; billId: string }
): Promise<Bill> {
  const bill = await db.transaction(async (tx) => {
    const b = await lockBill(tx, input.societyId, input.billId);
    if (!EDITABLE_STATUSES.includes(b.status as BillStatus)) {
      throw new AccountingError(`A ${b.status.replace("_", " ")} bill cannot be edited`, "INVALID_STATE", 409);
    }
    const has = (k: keyof BillInput) => Object.prototype.hasOwnProperty.call(input, k);
    const billType = (input.billType ?? b.billType) as BillType;
    const merged: BillInput = {
      billType,
      vendorId: has("vendorId") ? input.vendorId : b.vendorId,
      expenseAccountId: has("expenseAccountId") ? input.expenseAccountId : b.expenseAccountId,
      fundId: has("fundId") ? input.fundId : b.fundId,
      billNumber: has("billNumber") ? input.billNumber : b.billNumber,
      billDate: input.billDate ?? b.billDate,
      dueDate: has("dueDate") ? input.dueDate : b.dueDate,
      amount: input.amount ?? b.amount,
      taxAmount: input.taxAmount ?? b.taxAmount,
      description: has("description") ? input.description : b.description,
      paymentMode: billType === "direct_expense" ? (has("paymentMode") ? input.paymentMode : (b.paymentMode as ExpensePaymentMode | null)) : null,
      paidFromAccountId:
        billType === "direct_expense" ? (has("paidFromAccountId") ? input.paidFromAccountId : b.paidFromAccountId) : null,
      paymentReference:
        billType === "direct_expense" ? (has("paymentReference") ? input.paymentReference : b.paymentReference) : null,
    };
    const values = await normaliseBill(tx, input.societyId, merged);
    await assertInvoiceNumberFree(tx, input.societyId, values.vendorId, values.billNumber, b.id);
    const [row] = await tx
      .update(bills)
      .set({
        ...values,
        status: "draft",
        submittedAt: null,
        rejectedAt: null,
        rejectedByUserId: null,
        rejectionReason: null,
        updatedAt: new Date(),
      })
      .where(and(eq(bills.societyId, input.societyId), eq(bills.id, b.id)))
      .returning();
    return row;
  });
  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.userId,
    action: "expenses.bill.update",
    entityType: "bills",
    entityId: bill.id,
    metadata: { total: bill.totalAmount },
  });
  return bill;
}

/** Deletes a draft/rejected bill (never posted). Returns storage keys of its attachments to remove. */
export async function deleteBill(input: { societyId: string; userId: string; billId: string }): Promise<string[]> {
  const keys = await db.transaction(async (tx) => {
    const b = await lockBill(tx, input.societyId, input.billId);
    if (!EDITABLE_STATUSES.includes(b.status as BillStatus) || b.journalEntryId) {
      throw new AccountingError("Only draft or rejected bills can be deleted; cancel a posted bill instead", "INVALID_STATE", 409);
    }
    const files = await tx
      .delete(attachments)
      .where(
        and(eq(attachments.societyId, input.societyId), eq(attachments.entityType, "bill"), eq(attachments.entityId, b.id))
      )
      .returning({ key: attachments.objectKey });
    await tx.delete(bills).where(and(eq(bills.societyId, input.societyId), eq(bills.id, b.id)));
    return files.map((f) => f.key);
  });
  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.userId,
    action: "expenses.bill.delete",
    entityType: "bills",
    entityId: input.billId,
  });
  return keys;
}

export async function submitBill(input: { societyId: string; userId: string; billId: string }): Promise<Bill> {
  const bill = await db.transaction(async (tx) => {
    const b = await lockBill(tx, input.societyId, input.billId);
    if (b.status === "pending_approval") return b;
    if (b.status !== "draft") {
      throw new AccountingError(`A ${b.status.replace("_", " ")} bill cannot be submitted`, "INVALID_STATE", 409);
    }
    const [row] = await tx
      .update(bills)
      .set({ status: "pending_approval", submittedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(bills.societyId, input.societyId), eq(bills.id, b.id)))
      .returning();
    return row;
  });
  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.userId,
    action: "expenses.bill.submit",
    entityType: "bills",
    entityId: bill.id,
  });
  return bill;
}

export async function rejectBill(input: { societyId: string; userId: string; billId: string; reason: string }): Promise<Bill> {
  const reason = input.reason?.trim();
  if (!reason) throw new AccountingError("A reason is required to reject a bill", "REASON_REQUIRED", 400);
  const bill = await db.transaction(async (tx) => {
    const b = await lockBill(tx, input.societyId, input.billId);
    if (b.status !== "pending_approval") {
      throw new AccountingError("Only bills pending approval can be rejected", "INVALID_STATE", 409);
    }
    const [row] = await tx
      .update(bills)
      .set({
        status: "rejected",
        rejectedAt: new Date(),
        rejectedByUserId: input.userId,
        rejectionReason: reason.slice(0, 1000),
        updatedAt: new Date(),
      })
      .where(and(eq(bills.societyId, input.societyId), eq(bills.id, b.id)))
      .returning();
    return row;
  });
  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.userId,
    action: "expenses.bill.reject",
    entityType: "bills",
    entityId: bill.id,
    metadata: { reason },
  });
  return bill;
}

// ---------------------------------------------------------------------------------------------
// Approval = posting. The ONLY place a bill reaches the ledger.
// ---------------------------------------------------------------------------------------------

export interface ApproveResult {
  bill: Bill;
  journalEntryId: string;
  replay: boolean;
}

/**
 * Approves a draft / pending bill and posts it in one transaction:
 *   vendor bill    Dr Expense (fund) / Cr Sundry Creditors (vendor)              -> status approved
 *   direct expense Dr Expense (fund) / Cr Cash/Bank                                -> status paid
 *                  (with a vendor: also through Sundry Creditors so the vendor ledger shows it)
 * Maker-checker (society setting): the bill's creator cannot approve it.
 * Charging a fund ledger requires enough fund balance. Re-approving a posted bill is a no-op.
 */
export async function approveBill(input: {
  societyId: string;
  userId: string;
  billId: string;
  postingDate?: string;
}): Promise<ApproveResult> {
  const result = await db.transaction(async (tx) => {
    const b = await lockBill(tx, input.societyId, input.billId);
    if (b.journalEntryId && POSTED_STATUSES.includes(b.status as BillStatus)) {
      return { bill: b, journalEntryId: b.journalEntryId, replay: true };
    }
    if (b.status !== "draft" && b.status !== "pending_approval") {
      throw new AccountingError(`A ${b.status.replace("_", " ")} bill cannot be approved`, "INVALID_STATE", 409);
    }
    if (b.createdByUserId === input.userId && (await isMakerCheckerOn(tx, input.societyId))) {
      throw new AccountingError(
        "Maker-checker is on: a bill must be approved by someone other than the person who entered it",
        "MAKER_CHECKER",
        403
      );
    }
    const postingDate = input.postingDate ?? b.billDate;
    assertPastOrToday(postingDate, "postingDate");
    if (postingDate < b.billDate) {
      throw new AccountingError("postingDate cannot be before the bill date", "INVALID_DATE", 400);
    }

    // Re-validate against today's masters (accounts/vendor/fund may have changed since entry).
    const values = await normaliseBill(tx, input.societyId, {
      billType: b.billType as BillType,
      vendorId: b.vendorId,
      expenseAccountId: b.expenseAccountId,
      fundId: b.fundId,
      billNumber: b.billNumber,
      billDate: b.billDate,
      dueDate: b.dueDate,
      amount: b.amount,
      taxAmount: b.taxAmount,
      description: b.description,
      paymentMode: b.paymentMode as ExpensePaymentMode | null,
      paidFromAccountId: b.paidFromAccountId,
      paymentReference: b.paymentReference,
    });
    const total = money(values.totalAmount);
    const sys = await getExpenseSystemAccounts(tx, input.societyId);

    if (values.fundId) {
      const [fund] = await tx
        .select()
        .from(societyFunds)
        .where(and(eq(societyFunds.societyId, input.societyId), eq(societyFunds.id, values.fundId)))
        .limit(1);
      await lockRows(tx, "society_funds", input.societyId, [values.fundId]);
      if (fund?.controlAccountId === values.expenseAccountId) {
        const bal = money(await fundBalance(tx, input.societyId, fund.id, fund.controlAccountId));
        if (bal.lt(total)) {
          throw new AccountingError(
            `Fund ${fund.name} has only ${bal.toFixed(2)}; this bill needs ${total.toFixed(2)}`,
            "INSUFFICIENT_FUND_BALANCE",
            422
          );
        }
      }
    }

    const fy = await getOpenFinancialYear(tx, input.societyId, postingDate);
    const n = await reserveNumbers(tx, input.societyId, fy.id, SERIES.billDoc);
    const referenceNumber = docNumber(SERIES.billPrefix, fy.label, n);

    const vendorName = b.vendorId
      ? (
          await tx
            .select({ name: vendors.name })
            .from(vendors)
            .where(and(eq(vendors.societyId, input.societyId), eq(vendors.id, b.vendorId)))
            .limit(1)
        )[0]?.name
      : null;
    const what = [vendorName, values.billNumber ? `inv ${values.billNumber}` : null, values.description]
      .filter(Boolean)
      .join(" · ");
    const narration = `${referenceNumber}${what ? " · " + what : ""}`.slice(0, 500);
    const amt = fmt(total);
    const debitLine: JournalLineInput = {
      accountId: values.expenseAccountId,
      debit: amt,
      fundId: values.fundId,
      narration,
    };
    let lines: JournalLineInput[];
    if (values.billType === "vendor_bill") {
      lines = [debitLine, { accountId: sys.sundry_creditors, credit: amt, vendorId: values.vendorId, narration }];
    } else if (values.vendorId) {
      lines = [
        debitLine,
        { accountId: sys.sundry_creditors, credit: amt, vendorId: values.vendorId, narration },
        { accountId: sys.sundry_creditors, debit: amt, vendorId: values.vendorId, narration: `Paid · ${narration}`.slice(0, 500) },
        { accountId: values.paidFromAccountId!, credit: amt, narration: `Paid · ${narration}`.slice(0, 500) },
      ];
    } else {
      lines = [debitLine, { accountId: values.paidFromAccountId!, credit: amt, narration }];
    }

    const posted = await postJournalEntry(
      {
        societyId: input.societyId,
        entryDate: postingDate,
        description: `${values.billType === "vendor_bill" ? "Vendor bill" : "Expense"} ${referenceNumber}${what ? ": " + what : ""}`,
        sourceType: "bill",
        sourceId: b.id,
        idempotencyKey: `bill:${b.id}`,
        voucherSeries: values.billType === "vendor_bill" ? SERIES.billVoucher : SERIES.expenseVoucher,
        createdByUserId: input.userId,
        lines,
      },
      tx
    );

    const [row] = await tx
      .update(bills)
      .set({
        ...values,
        status: values.billType === "vendor_bill" ? "approved" : "paid",
        journalEntryId: posted.entry.id,
        referenceNumber,
        postingDate,
        financialYearId: fy.id,
        approvedByUserId: input.userId,
        approvedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(bills.societyId, input.societyId), eq(bills.id, b.id)))
      .returning();
    return { bill: row, journalEntryId: posted.entry.id, replay: false };
  });
  if (!result.replay) {
    await logSocietyAction({
      societyId: input.societyId,
      actorType: "staff",
      actorId: input.userId,
      action: "expenses.bill.approve",
      entityType: "bills",
      entityId: result.bill.id,
      metadata: { reference: result.bill.referenceNumber, total: result.bill.totalAmount, journalEntryId: result.journalEntryId },
    });
  }
  return result;
}

/**
 * Cancels a posted bill by reversing its journal entry (never deleting it).
 * A vendor bill with live payment allocations must have those payments reversed first.
 */
export async function cancelBill(input: {
  societyId: string;
  userId: string;
  billId: string;
  reason: string;
  cancellationDate?: string;
}): Promise<{ bill: Bill; reversalEntryId: string }> {
  const reason = input.reason?.trim();
  if (!reason) throw new AccountingError("A reason is required to cancel a bill", "REASON_REQUIRED", 400);
  const result = await db.transaction(async (tx) => {
    const b = await lockBill(tx, input.societyId, input.billId);
    if (!b.journalEntryId || !POSTED_STATUSES.includes(b.status as BillStatus)) {
      throw new AccountingError(
        b.status === "cancelled" ? "Bill is already cancelled" : "Only posted bills can be cancelled; delete a draft instead",
        "INVALID_STATE",
        409
      );
    }
    const paid = await paidOnBills(tx, input.societyId, [b.id]);
    if ((paid.get(b.id) ?? money(0)).gt(0)) {
      throw new AccountingError(
        "This bill has vendor payments applied; reverse those payments before cancelling the bill",
        "BILL_HAS_PAYMENTS",
        409
      );
    }
    const date = input.cancellationDate ?? todayIst();
    assertPastOrToday(date, "cancellationDate");
    const reversal = await reverseJournalEntry(
      { societyId: input.societyId, entryId: b.journalEntryId, reversalDate: date, reason: `Bill cancelled: ${reason}`, userId: input.userId },
      tx
    );
    const [row] = await tx
      .update(bills)
      .set({
        status: "cancelled",
        cancellationJournalEntryId: reversal.entry.id,
        cancelledByUserId: input.userId,
        cancelledAt: new Date(),
        cancelReason: reason.slice(0, 1000),
        updatedAt: new Date(),
      })
      .where(and(eq(bills.societyId, input.societyId), eq(bills.id, b.id)))
      .returning();
    return { bill: row, reversalEntryId: reversal.entry.id };
  });
  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.userId,
    action: "expenses.bill.cancel",
    entityType: "bills",
    entityId: result.bill.id,
    metadata: { reason, reversalEntryId: result.reversalEntryId },
  });
  return result;
}

// ---------------------------------------------------------------------------------------------
// Payment status helpers (used by vendor payments)
// ---------------------------------------------------------------------------------------------

/** Sum of live (unreversed) allocations per bill. */
export async function paidOnBills(conn: DbOrTx, societyId: string, billIds: string[]) {
  const out = new Map<string, ReturnType<typeof money>>();
  if (billIds.length === 0) return out;
  const rows = await conn
    .select({ billId: vendorPaymentAllocations.billId, paid: sql<string>`SUM(${vendorPaymentAllocations.amount})` })
    .from(vendorPaymentAllocations)
    .where(
      and(
        eq(vendorPaymentAllocations.societyId, societyId),
        inArray(vendorPaymentAllocations.billId, billIds),
        isNull(vendorPaymentAllocations.reversedAt)
      )
    )
    .groupBy(vendorPaymentAllocations.billId);
  for (const r of rows) out.set(r.billId, money(r.paid));
  return out;
}

/** Re-derives approved / partially_paid / paid for vendor bills from their live allocations. */
export async function refreshBillPaymentStatus(tx: DbTx, societyId: string, billIds: string[]) {
  const ids = [...new Set(billIds)];
  if (ids.length === 0) return;
  const rows = await tx
    .select()
    .from(bills)
    .where(and(eq(bills.societyId, societyId), inArray(bills.id, ids)));
  const paid = await paidOnBills(tx, societyId, ids);
  for (const b of rows) {
    if (b.billType !== "vendor_bill" || !POSTED_STATUSES.includes(b.status as BillStatus)) continue;
    const p = paid.get(b.id) ?? money(0);
    const next = p.gte(money(b.totalAmount)) ? "paid" : p.gt(0) ? "partially_paid" : "approved";
    if (next !== b.status) {
      await tx
        .update(bills)
        .set({ status: next, updatedAt: new Date() })
        .where(and(eq(bills.societyId, societyId), eq(bills.id, b.id)));
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------------------------

export interface BillFilter {
  societyId: string;
  status?: string;
  billType?: BillType;
  vendorId?: string;
  from?: string;
  to?: string;
  openOnly?: boolean;
  limit?: number;
}

export async function listBills(f: BillFilter) {
  const where: SQL[] = [eq(bills.societyId, f.societyId)];
  if (f.status) where.push(eq(bills.status, f.status));
  if (f.billType) where.push(eq(bills.billType, f.billType));
  if (f.vendorId) where.push(eq(bills.vendorId, f.vendorId));
  if (f.from) where.push(gte(bills.billDate, f.from));
  if (f.to) where.push(lte(bills.billDate, f.to));
  if (f.openOnly) where.push(inArray(bills.status, ["approved", "partially_paid"]), eq(bills.billType, "vendor_bill"));
  return queryBills(f.societyId, where, Math.min(Math.max(f.limit ?? 500, 1), 2000));
}

/** Bills with vendor/account/fund names and paid / outstanding amounts. */
async function queryBills(societyId: string, where: SQL[], limit: number) {
  const rows = await db
    .select({
      bill: bills,
      vendorName: vendors.name,
      accountCode: chartOfAccounts.code,
      accountName: chartOfAccounts.name,
      fundName: societyFunds.name,
    })
    .from(bills)
    .leftJoin(vendors, and(eq(vendors.societyId, bills.societyId), eq(vendors.id, bills.vendorId)))
    .leftJoin(
      chartOfAccounts,
      and(eq(chartOfAccounts.societyId, bills.societyId), eq(chartOfAccounts.id, bills.expenseAccountId))
    )
    .leftJoin(societyFunds, and(eq(societyFunds.societyId, bills.societyId), eq(societyFunds.id, bills.fundId)))
    .where(and(...where))
    .orderBy(desc(bills.billDate), desc(bills.createdAt))
    .limit(limit);
  const paid = await paidOnBills(
    db,
    societyId,
    rows.filter((r) => r.bill.billType === "vendor_bill").map((r) => r.bill.id)
  );
  return rows.map((r) => {
    const isVendorBill = r.bill.billType === "vendor_bill";
    const p = isVendorBill ? paid.get(r.bill.id) ?? money(0) : money(0);
    const posted = POSTED_STATUSES.includes(r.bill.status as BillStatus);
    return {
      ...r.bill,
      vendorName: r.vendorName,
      accountCode: r.accountCode,
      accountName: r.accountName,
      fundName: r.fundName,
      paidAmount: !isVendorBill && r.bill.status === "paid" ? r.bill.totalAmount : fmt(p),
      outstanding: posted && isVendorBill ? fmt(money(r.bill.totalAmount).minus(p)) : "0.00",
    };
  });
}

export async function getBillDetail(societyId: string, billId: string) {
  const [row] = await queryBills(societyId, [eq(bills.societyId, societyId), eq(bills.id, billId)], 1);
  if (!row) return null;
  const allocations = await db
    .select({
      id: vendorPaymentAllocations.id,
      amount: vendorPaymentAllocations.amount,
      reversedAt: vendorPaymentAllocations.reversedAt,
      paymentId: vendorPayments.id,
      paymentNumber: vendorPayments.paymentNumber,
      paymentDate: vendorPayments.paymentDate,
      paymentMode: vendorPayments.paymentMode,
      paymentStatus: vendorPayments.status,
    })
    .from(vendorPaymentAllocations)
    .innerJoin(
      vendorPayments,
      and(
        eq(vendorPayments.societyId, vendorPaymentAllocations.societyId),
        eq(vendorPayments.id, vendorPaymentAllocations.vendorPaymentId)
      )
    )
    .where(and(eq(vendorPaymentAllocations.societyId, societyId), eq(vendorPaymentAllocations.billId, billId)))
    .orderBy(asc(vendorPayments.paymentDate));
  const journalIds = [row.journalEntryId, row.cancellationJournalEntryId].filter((x): x is string => !!x);
  const journals = journalIds.length
    ? await db
        .select({
          id: journalEntries.id,
          voucherNumber: journalEntries.voucherNumber,
          entryDate: journalEntries.entryDate,
          status: journalEntries.status,
        })
        .from(journalEntries)
        .where(and(eq(journalEntries.societyId, societyId), inArray(journalEntries.id, journalIds)))
    : [];
  const files = await db
    .select({
      id: attachments.id,
      fileName: attachments.fileName,
      mimeType: attachments.mimeType,
      sizeBytes: attachments.sizeBytes,
      createdAt: attachments.createdAt,
    })
    .from(attachments)
    .where(and(eq(attachments.societyId, societyId), eq(attachments.entityType, "bill"), eq(attachments.entityId, billId)))
    .orderBy(asc(attachments.createdAt));
  return { bill: row, allocations, journals, attachments: files };
}
