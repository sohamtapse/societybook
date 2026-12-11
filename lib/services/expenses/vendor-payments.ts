import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, gte, inArray, isNull, lte, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { bills, chartOfAccounts, vendorPaymentAllocations, vendorPayments, vendors } from "@/db/schema";
import { AccountingError, isUniqueViolation } from "@/lib/accounting/errors";
import { fmt, money, sumMoney } from "@/lib/accounting/money";
import { logSocietyAction } from "@/lib/audit";
import { postJournalEntry, reverseJournalEntry } from "@/lib/services/accounting/posting";
import type { DbTx } from "@/lib/services/accounting/types";
import { docNumber, getOpenFinancialYear, reserveNumbers, todayIst } from "@/lib/services/collections/common";
import { paidOnBills, refreshBillPaymentStatus } from "./bills";
import {
  assertPastOrToday,
  cleanText,
  getExpenseSystemAccounts,
  lockRows,
  PAYMENT_MODES,
  positiveAmount,
  resolvePaidFromAccount,
  type ExpensePaymentMode,
} from "./common";

export type VendorPayment = typeof vendorPayments.$inferSelect;

export const PAYMENT_SERIES = {
  voucher: "PV", // Dr Sundry Creditors (vendor) / Cr Cash/Bank
  doc: "VPAYDOC", // voucher_sequences key for payment numbers (never a journal series)
  prefix: "VP",
} as const;

export interface AllocationInput {
  billId: string;
  amount: string | number;
}

type Decimal = ReturnType<typeof money>;

/**
 * Decides which open bills of `vendorId` the money settles.
 *  - explicit: each bill must be an approved, uncancelled vendor bill of the same vendor with enough
 *    outstanding; the total cannot exceed `available`.
 *  - automatic: oldest bills first (due date, then bill date) until the money runs out.
 * Returns only rows with amount > 0. Caller must hold the vendor lock.
 */
async function planAllocations(
  tx: DbTx,
  societyId: string,
  vendorId: string,
  available: Decimal,
  explicit: AllocationInput[] | undefined,
  excludeBillIds: string[] = []
): Promise<Array<{ billId: string; amount: Decimal }>> {
  if (explicit) {
    const seen = new Set<string>();
    const wanted = explicit.map((a, i) => {
      if (seen.has(a.billId)) throw new AccountingError("A bill appears twice in the allocations", "DUPLICATE_ALLOCATION", 400);
      seen.add(a.billId);
      return { billId: a.billId, amount: positiveAmount(a.amount, `allocations[${i}].amount`) };
    });
    if (wanted.length === 0) return [];
    const total = sumMoney(wanted.map((w) => w.amount));
    if (total.gt(available)) {
      throw new AccountingError(
        `Allocations (${fmt(total)}) exceed the money available (${fmt(available)})`,
        "OVER_ALLOCATED",
        422
      );
    }
    const ids = wanted.map((w) => w.billId);
    await lockRows(tx, "bills", societyId, ids);
    const rows = await tx
      .select()
      .from(bills)
      .where(and(eq(bills.societyId, societyId), inArray(bills.id, ids)));
    const byId = new Map(rows.map((b) => [b.id, b]));
    const paid = await paidOnBills(tx, societyId, ids);
    for (const w of wanted) {
      const b = byId.get(w.billId);
      if (!b) throw new AccountingError("Bill not found in this society", "BILL_NOT_FOUND", 422);
      if (b.vendorId !== vendorId) {
        throw new AccountingError("A payment can only settle bills of its own vendor", "VENDOR_MISMATCH", 422);
      }
      if (b.billType !== "vendor_bill" || !["approved", "partially_paid"].includes(b.status)) {
        throw new AccountingError(
          `Bill ${b.referenceNumber ?? b.billNumber ?? b.id} is not an approved, unpaid vendor bill`,
          "BILL_NOT_PAYABLE",
          422
        );
      }
      const outstanding = money(b.totalAmount).minus(paid.get(b.id) ?? 0);
      if (w.amount.gt(outstanding)) {
        throw new AccountingError(
          `Bill ${b.referenceNumber}: only ${fmt(outstanding)} is outstanding`,
          "OVER_ALLOCATED",
          422
        );
      }
    }
    return wanted;
  }

  // automatic: oldest first
  const open = await tx
    .select()
    .from(bills)
    .where(
      and(
        eq(bills.societyId, societyId),
        eq(bills.vendorId, vendorId),
        eq(bills.billType, "vendor_bill"),
        inArray(bills.status, ["approved", "partially_paid"])
      )
    )
    .orderBy(sql`${bills.dueDate} ASC NULLS LAST`, asc(bills.billDate), asc(bills.createdAt));
  if (open.length === 0) return [];
  await lockRows(tx, "bills", societyId, open.map((b) => b.id));
  const paid = await paidOnBills(tx, societyId, open.map((b) => b.id));
  const out: Array<{ billId: string; amount: Decimal }> = [];
  let left = available;
  for (const b of open) {
    if (left.lte(0)) break;
    if (excludeBillIds.includes(b.id)) continue;
    const outstanding = money(b.totalAmount).minus(paid.get(b.id) ?? 0);
    if (outstanding.lte(0)) continue;
    const take = outstanding.lt(left) ? outstanding : left;
    out.push({ billId: b.id, amount: take });
    left = left.minus(take);
  }
  return out;
}

async function insertAllocations(
  tx: DbTx,
  societyId: string,
  paymentId: string,
  plan: Array<{ billId: string; amount: Decimal }>
) {
  if (plan.length === 0) return;
  const existing = await tx
    .select({ billId: vendorPaymentAllocations.billId })
    .from(vendorPaymentAllocations)
    .where(
      and(
        eq(vendorPaymentAllocations.societyId, societyId),
        eq(vendorPaymentAllocations.vendorPaymentId, paymentId),
        inArray(vendorPaymentAllocations.billId, plan.map((p) => p.billId))
      )
    );
  if (existing.length) {
    throw new AccountingError(
      "This payment already settles part of one of these bills; record the rest with a new payment",
      "DUPLICATE_ALLOCATION",
      409
    );
  }
  await tx.insert(vendorPaymentAllocations).values(
    plan.map((p) => ({ societyId, vendorPaymentId: paymentId, billId: p.billId, amount: fmt(p.amount) }))
  );
  await refreshBillPaymentStatus(tx, societyId, plan.map((p) => p.billId));
}

async function lockPayment(tx: DbTx, societyId: string, paymentId: string): Promise<VendorPayment> {
  await tx.execute(
    sql`SELECT id FROM vendor_payments WHERE society_id = ${societyId} AND id = ${paymentId} FOR UPDATE`
  );
  const [p] = await tx
    .select()
    .from(vendorPayments)
    .where(and(eq(vendorPayments.societyId, societyId), eq(vendorPayments.id, paymentId)))
    .limit(1);
  if (!p) throw new AccountingError("Vendor payment not found", "NOT_FOUND", 404);
  return p;
}

async function allocatedOnPayment(tx: DbTx, societyId: string, paymentId: string): Promise<Decimal> {
  const [r] = await tx
    .select({ total: sql<string>`COALESCE(SUM(${vendorPaymentAllocations.amount}), 0)` })
    .from(vendorPaymentAllocations)
    .where(
      and(
        eq(vendorPaymentAllocations.societyId, societyId),
        eq(vendorPaymentAllocations.vendorPaymentId, paymentId),
        isNull(vendorPaymentAllocations.reversedAt)
      )
    );
  return money(r.total);
}

export interface RecordVendorPaymentInput {
  societyId: string;
  userId: string;
  vendorId: string;
  amount: string | number;
  paymentDate: string;
  paymentMode: ExpensePaymentMode;
  paidFromAccountId?: string | null;
  reference?: string | null;
  remarks?: string | null;
  /** Explicit bill split. Omit to settle the oldest open bills automatically. */
  allocations?: AllocationInput[];
  /** false = keep the whole amount as an advance (no bill settled). Default true. */
  autoAllocate?: boolean;
  idempotencyKey?: string | null;
}

/**
 * Pays a vendor in one transaction: posts Dr Sundry Creditors (vendor) / Cr Cash/Bank, numbers the
 * payment, applies it to bills and updates bill statuses. Any unapplied remainder stays on the
 * vendor's ledger as an advance and can be applied to later bills with allocateVendorPayment.
 */
export async function recordVendorPayment(input: RecordVendorPaymentInput) {
  const amount = positiveAmount(input.amount);
  assertPastOrToday(input.paymentDate, "paymentDate");
  if (!PAYMENT_MODES.includes(input.paymentMode)) {
    throw new AccountingError(`paymentMode must be one of ${PAYMENT_MODES.join(", ")}`, "INVALID_PAYMENT_MODE", 400);
  }
  if ((input.paymentMode === "cheque" || input.paymentMode === "bank_transfer") && !input.reference?.trim()) {
    throw new AccountingError("Enter the cheque number / UTR for this payment", "REFERENCE_REQUIRED", 400);
  }
  const key = cleanText(input.idempotencyKey, 128);

  const run = () =>
    db.transaction(async (tx) => {
      if (key) {
        const [prior] = await tx
          .select()
          .from(vendorPayments)
          .where(and(eq(vendorPayments.societyId, input.societyId), eq(vendorPayments.idempotencyKey, key)))
          .limit(1);
        if (prior) return { payment: prior, replay: true, journalEntryId: prior.journalEntryId };
      }
      await lockRows(tx, "vendors", input.societyId, [input.vendorId]);
      const [vendor] = await tx
        .select()
        .from(vendors)
        .where(and(eq(vendors.societyId, input.societyId), eq(vendors.id, input.vendorId)))
        .limit(1);
      if (!vendor) throw new AccountingError("Vendor not found in this society", "VENDOR_NOT_FOUND", 422);

      const sys = await getExpenseSystemAccounts(tx, input.societyId);
      const paidFrom = await resolvePaidFromAccount(tx, input.societyId, input.paymentMode, sys, input.paidFromAccountId);
      const fy = await getOpenFinancialYear(tx, input.societyId, input.paymentDate);
      const plan =
        input.autoAllocate === false && !input.allocations
          ? []
          : await planAllocations(tx, input.societyId, vendor.id, amount, input.allocations);

      const paymentId = randomUUID();
      const paymentNumber = docNumber(
        PAYMENT_SERIES.prefix,
        fy.label,
        await reserveNumbers(tx, input.societyId, fy.id, PAYMENT_SERIES.doc)
      );
      const reference = cleanText(input.reference, 64);
      const narration = `${paymentNumber} · ${vendor.name}${reference ? " · ref " + reference : ""}`.slice(0, 500);
      const amt = fmt(amount);
      const posted = await postJournalEntry(
        {
          societyId: input.societyId,
          entryDate: input.paymentDate,
          description: `Payment to ${vendor.name} (${paymentNumber})`,
          sourceType: "vendor_payment",
          sourceId: paymentId,
          idempotencyKey: `vendor_payment:${paymentId}`,
          voucherSeries: PAYMENT_SERIES.voucher,
          createdByUserId: input.userId,
          lines: [
            { accountId: sys.sundry_creditors, debit: amt, vendorId: vendor.id, narration },
            { accountId: paidFrom, credit: amt, narration },
          ],
        },
        tx
      );
      const [payment] = await tx
        .insert(vendorPayments)
        .values({
          id: paymentId,
          societyId: input.societyId,
          vendorId: vendor.id,
          financialYearId: fy.id,
          paymentNumber,
          paymentDate: input.paymentDate,
          amount: amt,
          paymentMode: input.paymentMode,
          paidFromAccountId: paidFrom,
          reference,
          remarks: cleanText(input.remarks, 2000),
          status: "posted",
          journalEntryId: posted.entry.id,
          idempotencyKey: key,
          createdByUserId: input.userId,
        })
        .returning();
      await insertAllocations(tx, input.societyId, payment.id, plan);
      return { payment, replay: false, journalEntryId: posted.entry.id };
    });

  let result;
  try {
    result = await run();
  } catch (e) {
    // two identical requests racing: the loser sees the winner's payment
    if (key && isUniqueViolation(e, "vendor_payments_idempotency_uq")) result = await run();
    else throw e;
  }
  if (!result.replay) {
    await logSocietyAction({
      societyId: input.societyId,
      actorType: "staff",
      actorId: input.userId,
      action: "expenses.vendor_payment.create",
      entityType: "vendor_payments",
      entityId: result.payment.id,
      metadata: { number: result.payment.paymentNumber, amount: result.payment.amount, vendorId: input.vendorId },
    });
  }
  return { ...result, detail: await getVendorPaymentDetail(input.societyId, result.payment.id) };
}

/** Applies a payment's unallocated money (vendor advance) to bills. No journal entry: the money is already on the vendor's ledger. */
export async function allocateVendorPayment(input: {
  societyId: string;
  userId: string;
  paymentId: string;
  allocations?: AllocationInput[];
}) {
  const applied = await db.transaction(async (tx) => {
    const p0 = await tx
      .select({ vendorId: vendorPayments.vendorId })
      .from(vendorPayments)
      .where(and(eq(vendorPayments.societyId, input.societyId), eq(vendorPayments.id, input.paymentId)))
      .limit(1);
    if (!p0.length) throw new AccountingError("Vendor payment not found", "NOT_FOUND", 404);
    await lockRows(tx, "vendors", input.societyId, [p0[0].vendorId]); // same lock order as recordVendorPayment
    const p = await lockPayment(tx, input.societyId, input.paymentId);
    if (p.status !== "posted") throw new AccountingError("A reversed payment cannot be applied", "INVALID_STATE", 409);
    const available = money(p.amount).minus(await allocatedOnPayment(tx, input.societyId, p.id));
    if (available.lte(0)) throw new AccountingError("This payment is already fully applied to bills", "NOTHING_TO_ALLOCATE", 409);
    const linked = await tx
      .select({ billId: vendorPaymentAllocations.billId })
      .from(vendorPaymentAllocations)
      .where(
        and(eq(vendorPaymentAllocations.societyId, input.societyId), eq(vendorPaymentAllocations.vendorPaymentId, p.id))
      );
    const plan = await planAllocations(
      tx,
      input.societyId,
      p.vendorId,
      available,
      input.allocations,
      linked.map((l) => l.billId)
    );
    if (plan.length === 0) throw new AccountingError("No open bills of this vendor to apply the payment to", "NOTHING_TO_ALLOCATE", 409);
    await insertAllocations(tx, input.societyId, p.id, plan);
    return plan;
  });
  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.userId,
    action: "expenses.vendor_payment.allocate",
    entityType: "vendor_payments",
    entityId: input.paymentId,
    metadata: { allocations: applied.map((a) => ({ billId: a.billId, amount: fmt(a.amount) })) },
  });
  return getVendorPaymentDetail(input.societyId, input.paymentId);
}

/** Bounced cheque / wrong entry: reverses the journal, releases the bills it settled. */
export async function reverseVendorPayment(input: {
  societyId: string;
  userId: string;
  paymentId: string;
  reason: string;
  reversalDate?: string;
}) {
  const reason = input.reason?.trim();
  if (!reason) throw new AccountingError("A reason is required to reverse a payment", "REASON_REQUIRED", 400);
  const result = await db.transaction(async (tx) => {
    const p0 = await tx
      .select({ vendorId: vendorPayments.vendorId })
      .from(vendorPayments)
      .where(and(eq(vendorPayments.societyId, input.societyId), eq(vendorPayments.id, input.paymentId)))
      .limit(1);
    if (!p0.length) throw new AccountingError("Vendor payment not found", "NOT_FOUND", 404);
    await lockRows(tx, "vendors", input.societyId, [p0[0].vendorId]);
    const p = await lockPayment(tx, input.societyId, input.paymentId);
    if (p.status !== "posted") throw new AccountingError("Payment is already reversed", "INVALID_STATE", 409);
    const date = input.reversalDate ?? todayIst();
    assertPastOrToday(date, "reversalDate");
    const reversal = await reverseJournalEntry(
      { societyId: input.societyId, entryId: p.journalEntryId, reversalDate: date, reason: `Vendor payment reversed: ${reason}`, userId: input.userId },
      tx
    );
    const released = await tx
      .update(vendorPaymentAllocations)
      .set({ reversedAt: new Date() })
      .where(
        and(
          eq(vendorPaymentAllocations.societyId, input.societyId),
          eq(vendorPaymentAllocations.vendorPaymentId, p.id),
          isNull(vendorPaymentAllocations.reversedAt)
        )
      )
      .returning({ billId: vendorPaymentAllocations.billId });
    const [row] = await tx
      .update(vendorPayments)
      .set({
        status: "reversed",
        reversalJournalEntryId: reversal.entry.id,
        reversedAt: new Date(),
        reversedByUserId: input.userId,
        reversalReason: reason.slice(0, 1000),
      })
      .where(and(eq(vendorPayments.societyId, input.societyId), eq(vendorPayments.id, p.id)))
      .returning();
    await refreshBillPaymentStatus(tx, input.societyId, released.map((r) => r.billId));
    return { payment: row, reversalEntryId: reversal.entry.id, releasedBillIds: released.map((r) => r.billId) };
  });
  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.userId,
    action: "expenses.vendor_payment.reverse",
    entityType: "vendor_payments",
    entityId: input.paymentId,
    metadata: { reason, reversalEntryId: result.reversalEntryId },
  });
  return result;
}

// ---------------------------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------------------------

export async function listVendorPayments(params: {
  societyId: string;
  vendorId?: string;
  status?: string;
  from?: string;
  to?: string;
  limit?: number;
}) {
  const where: SQL[] = [eq(vendorPayments.societyId, params.societyId)];
  if (params.vendorId) where.push(eq(vendorPayments.vendorId, params.vendorId));
  if (params.status) where.push(eq(vendorPayments.status, params.status));
  if (params.from) where.push(gte(vendorPayments.paymentDate, params.from));
  if (params.to) where.push(lte(vendorPayments.paymentDate, params.to));
  return queryVendorPayments(params.societyId, where, Math.min(Math.max(params.limit ?? 500, 1), 2000));
}

async function queryVendorPayments(societyId: string, where: SQL[], limit: number) {
  const rows = await db
    .select({
      payment: vendorPayments,
      vendorName: vendors.name,
      accountName: chartOfAccounts.name,
    })
    .from(vendorPayments)
    .innerJoin(vendors, and(eq(vendors.societyId, vendorPayments.societyId), eq(vendors.id, vendorPayments.vendorId)))
    .leftJoin(
      chartOfAccounts,
      and(eq(chartOfAccounts.societyId, vendorPayments.societyId), eq(chartOfAccounts.id, vendorPayments.paidFromAccountId))
    )
    .where(and(...where))
    .orderBy(desc(vendorPayments.paymentDate), desc(vendorPayments.createdAt))
    .limit(limit);
  const ids = rows.map((r) => r.payment.id);
  const alloc = ids.length
    ? await db
        .select({
          paymentId: vendorPaymentAllocations.vendorPaymentId,
          total: sql<string>`SUM(${vendorPaymentAllocations.amount})`,
        })
        .from(vendorPaymentAllocations)
        .where(
          and(
            eq(vendorPaymentAllocations.societyId, societyId),
            inArray(vendorPaymentAllocations.vendorPaymentId, ids),
            isNull(vendorPaymentAllocations.reversedAt)
          )
        )
        .groupBy(vendorPaymentAllocations.vendorPaymentId)
    : [];
  const allocMap = new Map(alloc.map((a) => [a.paymentId, money(a.total)]));
  return rows.map((r) => {
    const allocated = allocMap.get(r.payment.id) ?? money(0);
    return {
      ...r.payment,
      vendorName: r.vendorName,
      paidFromAccountName: r.accountName,
      allocatedAmount: fmt(allocated),
      unallocatedAmount: r.payment.status === "posted" ? fmt(money(r.payment.amount).minus(allocated)) : "0.00",
    };
  });
}

export async function getVendorPaymentDetail(societyId: string, paymentId: string) {
  const [p] = await queryVendorPayments(
    societyId,
    [eq(vendorPayments.societyId, societyId), eq(vendorPayments.id, paymentId)],
    1
  );
  if (!p) return null;
  const allocations = await db
    .select({
      id: vendorPaymentAllocations.id,
      billId: bills.id,
      amount: vendorPaymentAllocations.amount,
      reversedAt: vendorPaymentAllocations.reversedAt,
      referenceNumber: bills.referenceNumber,
      billNumber: bills.billNumber,
      billDate: bills.billDate,
      billTotal: bills.totalAmount,
      billStatus: bills.status,
    })
    .from(vendorPaymentAllocations)
    .innerJoin(bills, and(eq(bills.societyId, vendorPaymentAllocations.societyId), eq(bills.id, vendorPaymentAllocations.billId)))
    .where(and(eq(vendorPaymentAllocations.societyId, societyId), eq(vendorPaymentAllocations.vendorPaymentId, paymentId)))
    .orderBy(asc(bills.billDate));
  return { payment: p, allocations };
}
