import { randomUUID } from "node:crypto";
import { and, desc, eq, isNull, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import {
  chartOfAccounts,
  maintenanceDemands,
  paymentAllocations,
  paymentVerifications,
  payments,
  receipts,
  societyPaymentMethods,
  societySettings,
} from "@/db/schema";
import { AccountingError, isUniqueViolation } from "@/lib/accounting/errors";
import { isValidIsoDate } from "@/lib/accounting/dates";
import { fmt, money, parseMoney } from "@/lib/accounting/money";
import { postJournalEntry, reverseJournalEntry, type JournalLineInput } from "@/lib/services/accounting/posting";
import type { DbOrTx, DbTx } from "@/lib/services/accounting/types";
import {
  docNumber,
  getFlatLabels,
  getOpenFinancialYear,
  getSystemAccounts,
  lockFlats,
  reserveNumbers,
  todayIst,
  type SystemAccounts,
} from "./common";
import { periodLabel } from "./period";
import { discountOfPayment, grantYearDiscountsInTx, reverseYearDiscountsInTx } from "./year-discount";
import { flatOpenItems, planExplicit, planFifo, type ExplicitAllocationInput } from "./allocation";

export type Payment = typeof payments.$inferSelect;
export type PaymentMode = "razorpay" | "upi" | "bank_transfer" | "cash" | "cheque";

export const MODE_LABEL: Record<PaymentMode, string> = {
  razorpay: "Online (Razorpay)",
  upi: "UPI",
  bank_transfer: "Bank transfer",
  cash: "Cash",
  cheque: "Cheque",
};

/** Upper bound per single payment (guards typos like an extra zero). */
export const MAX_PAYMENT = money("10000000.00");

function parseAmount(v: string | number): ReturnType<typeof money> {
  const amt = parseMoney(v, "amount");
  if (amt.lte(0)) throw new AccountingError("Amount must be greater than zero", "INVALID_AMOUNT", 400);
  if (amt.gt(MAX_PAYMENT)) throw new AccountingError("Amount is too large for a single payment", "INVALID_AMOUNT", 400);
  return amt;
}

function assertPaymentDate(date: string) {
  if (!isValidIsoDate(date)) throw new AccountingError("paymentDate must be YYYY-MM-DD", "INVALID_DATE", 400);
  const today = todayIst();
  if (date > today) throw new AccountingError("Payment date cannot be in the future", "INVALID_DATE", 400);
}

async function resolveDepositAccount(
  conn: DbOrTx,
  societyId: string,
  mode: PaymentMode,
  acc: SystemAccounts,
  requested?: string | null
): Promise<string> {
  if (!requested) return mode === "cash" ? acc.cash : acc.bank;
  const [a] = await conn
    .select()
    .from(chartOfAccounts)
    .where(and(eq(chartOfAccounts.societyId, societyId), eq(chartOfAccounts.id, requested)))
    .limit(1);
  if (!a || a.accountType !== "asset" || a.isGroup || !a.isActive || a.requiresFlat || a.requiresVendor || a.requiresFund) {
    throw new AccountingError(
      "Deposit account must be an active cash/bank asset ledger of this society",
      "INVALID_DEPOSIT_ACCOUNT",
      422
    );
  }
  return a.id;
}

async function receiptPrefix(conn: DbOrTx, societyId: string): Promise<string> {
  const [s] = await conn
    .select({ prefix: societySettings.receiptPrefix })
    .from(societySettings)
    .where(eq(societySettings.societyId, societyId))
    .limit(1);
  const p = (s?.prefix ?? "REC").trim().toUpperCase().replace(/[^A-Z0-9-]/g, "");
  return p || "REC";
}

export interface ConfirmResult {
  payment: Payment;
  receipt: typeof receipts.$inferSelect;
  journalEntryId: string;
  voucherNumber: string;
  allocated: string;
  advance: string;
  /** Full-year discount this payment earned (null = none). */
  yearDiscount: string | null;
  replay: boolean;
}

/**
 * THE single place a payment becomes money in the books. Caller must hold the payment row lock.
 * In one transaction: allocate (oldest dues first, interest before principal, or staff-chosen),
 * post Dr Cash/Bank / Cr Receivables (+ Member Advances for any excess), issue the receipt,
 * mark the payment approved. Idempotent via journal key `payment:<id>`.
 */
export async function confirmPaymentInTx(
  tx: DbTx,
  params: {
    societyId: string;
    payment: Payment;
    postingDate: string;
    depositAccountId?: string | null;
    allocations?: ExplicitAllocationInput[];
    userId?: string | null;
  }
): Promise<ConfirmResult> {
  const { societyId, payment } = params;
  if (payment.status === "approved") {
    const [r] = await tx
      .select()
      .from(receipts)
      .where(and(eq(receipts.societyId, societyId), eq(receipts.paymentId, payment.id)))
      .limit(1);
    return {
      payment,
      receipt: r,
      journalEntryId: payment.journalEntryId!,
      voucherNumber: "",
      allocated: "",
      advance: "",
      yearDiscount: null,
      replay: true,
    };
  }
  if (!["pending_verification", "initiated", "failed"].includes(payment.status)) {
    throw new AccountingError(`A ${payment.status.replace("_", " ")} payment cannot be approved`, "INVALID_STATE", 409);
  }
  if (!isValidIsoDate(params.postingDate)) {
    throw new AccountingError("postingDate must be YYYY-MM-DD", "INVALID_DATE", 400);
  }
  if (params.postingDate < payment.paymentDate) {
    throw new AccountingError("Posting date cannot be before the payment date", "INVALID_DATE", 400);
  }

  await lockFlats(tx, societyId, [payment.flatId]);
  const acc = await getSystemAccounts(tx, societyId);
  const mode = payment.paymentMode as PaymentMode;
  const depositAccountId = await resolveDepositAccount(tx, societyId, mode, acc, params.depositAccountId ?? payment.depositAccountId);
  const amount = money(payment.amount);

  const items = await flatOpenItems(tx, societyId, payment.flatId, acc);
  const plan = params.allocations?.length
    ? planExplicit(items, amount, params.allocations)
    : planFifo(items, amount);

  const fy = await getOpenFinancialYear(tx, societyId, params.postingDate);
  const prefix = await receiptPrefix(tx, societyId);
  const receiptNumber = docNumber(prefix, fy.label, await reserveNumbers(tx, societyId, fy.id, "RCPT"));
  const [flat] = await getFlatLabels(tx, societyId, [payment.flatId]);

  const ref = payment.utrReference ?? payment.chequeNumber ?? payment.gatewayPaymentId;
  const narration = `Flat ${flat?.label ?? ""} · ${receiptNumber}`;
  const lines: JournalLineInput[] = [{ accountId: depositAccountId, debit: fmt(amount), narration }];
  if (plan.totalInterest.gt(0)) {
    lines.push({ accountId: acc.interest_receivable, credit: fmt(plan.totalInterest), flatId: payment.flatId, narration });
  }
  if (plan.totalPrincipal.gt(0)) {
    lines.push({ accountId: acc.maintenance_receivable, credit: fmt(plan.totalPrincipal), flatId: payment.flatId, narration });
  }
  if (plan.leftover.gt(0)) {
    lines.push({
      accountId: acc.member_advances,
      credit: fmt(plan.leftover),
      flatId: payment.flatId,
      narration: `${narration} · advance`,
    });
  }

  const { entry } = await postJournalEntry(
    {
      societyId,
      entryDate: params.postingDate,
      description:
        `Maintenance received from Flat ${flat?.label ?? ""} by ${MODE_LABEL[mode] ?? mode}` +
        (ref ? ` (ref ${ref})` : "") +
        ` · ${receiptNumber}`,
      sourceType: "payment_receipt",
      sourceId: payment.id,
      idempotencyKey: `payment:${payment.id}`,
      voucherSeries: "RV",
      createdByUserId: params.userId ?? null,
      lines,
    },
    tx
  );

  if (plan.allocations.length) {
    await tx.insert(paymentAllocations).values(
      plan.allocations.map((a) => ({
        societyId,
        paymentId: payment.id,
        demandId: a.demandId,
        allocatedAmount: fmt(a.principal.plus(a.interest)),
        principalAmount: fmt(a.principal),
        interestAmount: fmt(a.interest),
        allocationType: "payment",
        journalEntryId: entry.id,
      }))
    );
  }

  const [updated] = await tx
    .update(payments)
    .set({
      status: "approved",
      journalEntryId: entry.id,
      depositAccountId,
      verifiedAt: new Date(),
      failureReason: null,
      updatedAt: new Date(),
    })
    .where(and(eq(payments.societyId, societyId), eq(payments.id, payment.id)))
    .returning();

  const [receipt] = await tx
    .insert(receipts)
    .values({
      societyId,
      financialYearId: fy.id,
      paymentId: payment.id,
      flatId: payment.flatId,
      receiptSeries: prefix.slice(0, 16),
      receiptNumber,
      receiptDate: params.postingDate,
      amount: fmt(amount),
      status: "issued",
      issuedByUserId: params.userId ?? null,
    })
    .returning();

  // Paid the whole year in time? The discount goes to the flat's advance, and settles what it can.
  const granted = await grantYearDiscountsInTx(tx, {
    societyId,
    flatIds: [payment.flatId],
    date: params.postingDate,
    userId: params.userId,
    acc,
  });
  const yearDiscount = granted.get(payment.flatId) ?? null;
  if (yearDiscount) {
    await applyAdvancesForFlatInTx(tx, { societyId, flatId: payment.flatId, date: params.postingDate, userId: params.userId, acc });
  }

  return {
    payment: updated,
    receipt,
    journalEntryId: entry.id,
    voucherNumber: entry.voucherNumber,
    allocated: fmt(plan.totalPrincipal.plus(plan.totalInterest)),
    advance: fmt(plan.leftover),
    yearDiscount,
    replay: false,
  };
}

async function lockPayment(tx: DbTx, societyId: string, paymentId: string): Promise<Payment> {
  await tx.execute(sql`SELECT id FROM payments WHERE society_id = ${societyId} AND id = ${paymentId} FOR UPDATE`);
  const [p] = await tx
    .select()
    .from(payments)
    .where(and(eq(payments.societyId, societyId), eq(payments.id, paymentId)))
    .limit(1);
  if (!p) throw new AccountingError("Payment not found", "NOT_FOUND", 404);
  return p;
}

// ---------------------------------------------------------------------------------------------
// Resident: submit a UPI / bank-transfer reference for verification (never marks anything paid).
// ---------------------------------------------------------------------------------------------

export interface ResidentSubmission {
  societyId: string;
  flatId: string;
  portalAccountId: string;
  amount: string | number;
  paymentDate: string;
  mode: "upi" | "bank_transfer";
  paymentMethodId?: string | null;
  utrReference: string;
  remarks?: string | null;
  idempotencyKey?: string | null;
  paymentId?: string;
}

export function normaliseUtr(v: string): string {
  const s = v.trim().toUpperCase().replace(/\s+/g, "");
  if (!/^[A-Z0-9/-]{6,35}$/.test(s)) {
    throw new AccountingError(
      "Enter the UTR / transaction reference exactly as shown in your banking app (6–35 letters/digits)",
      "INVALID_UTR",
      400
    );
  }
  return s;
}

async function assertMethod(conn: DbOrTx, societyId: string, methodId: string, mode: "upi" | "bank_transfer") {
  const [m] = await conn
    .select()
    .from(societyPaymentMethods)
    .where(and(eq(societyPaymentMethods.societyId, societyId), eq(societyPaymentMethods.id, methodId)))
    .limit(1);
  const expected = mode === "upi" ? "upi_qr" : "bank_transfer";
  if (!m || !m.isActive || m.methodType !== expected) {
    throw new AccountingError("That payment method is not available", "INVALID_METHOD", 422);
  }
}

export async function submitResidentPayment(input: ResidentSubmission): Promise<{ payment: Payment; replay: boolean }> {
  const amount = parseAmount(input.amount);
  assertPaymentDate(input.paymentDate);
  const utr = normaliseUtr(input.utrReference);
  if (input.paymentMethodId) await assertMethod(db, input.societyId, input.paymentMethodId, input.mode);
  const idem = input.idempotencyKey?.trim() || null;
  if (idem && idem.length > 128) throw new AccountingError("idempotencyKey too long", "INVALID_IDEMPOTENCY", 400);

  if (idem) {
    const [prior] = await db
      .select()
      .from(payments)
      .where(and(eq(payments.societyId, input.societyId), eq(payments.idempotencyKey, idem)))
      .limit(1);
    if (prior) {
      if (prior.flatId !== input.flatId) throw new AccountingError("idempotencyKey conflict", "IDEMPOTENCY_CONFLICT", 409);
      return { payment: prior, replay: true };
    }
  }
  try {
    const [p] = await db
      .insert(payments)
      .values({
        ...(input.paymentId ? { id: input.paymentId } : {}),
        societyId: input.societyId,
        flatId: input.flatId,
        paymentMethodId: input.paymentMethodId ?? null,
        paymentMode: input.mode,
        amount: fmt(amount),
        paymentDate: input.paymentDate,
        utrReference: utr,
        remarks: input.remarks?.trim().slice(0, 1000) || null,
        submittedByType: "resident",
        submittedById: input.portalAccountId,
        status: "pending_verification",
        idempotencyKey: idem,
      })
      .returning();
    return { payment: p, replay: false };
  } catch (e) {
    if (isUniqueViolation(e, "payments_live_utr_uq")) {
      throw new AccountingError(
        "This UTR / reference has already been submitted and is pending or approved",
        "DUPLICATE_UTR",
        409
      );
    }
    if (isUniqueViolation(e, "payments_idempotency_uq")) {
      const [prior] = await db
        .select()
        .from(payments)
        .where(and(eq(payments.societyId, input.societyId), eq(payments.idempotencyKey, idem!)))
        .limit(1);
      if (prior && prior.flatId === input.flatId) return { payment: prior, replay: true };
    }
    throw e;
  }
}

// ---------------------------------------------------------------------------------------------
// Staff: record a payment received at the office (cash / cheque / transfer / UPI).
// ---------------------------------------------------------------------------------------------

export interface StaffPaymentInput {
  societyId: string;
  userId: string;
  flatId: string;
  amount: string | number;
  paymentDate: string;
  mode: Exclude<PaymentMode, "razorpay">;
  utrReference?: string | null;
  chequeNumber?: string | null;
  remarks?: string | null;
  depositAccountId?: string | null;
  /** true (default): approve + receipt immediately. false: leave pending for a second person. */
  approveNow?: boolean;
  postingDate?: string;
  allocations?: ExplicitAllocationInput[];
  idempotencyKey?: string | null;
}

export async function recordStaffPayment(input: StaffPaymentInput) {
  const amount = parseAmount(input.amount);
  assertPaymentDate(input.paymentDate);
  const utr = input.utrReference?.trim() ? normaliseUtr(input.utrReference) : null;
  if ((input.mode === "upi" || input.mode === "bank_transfer") && !utr) {
    throw new AccountingError("UTR / transaction reference is required for UPI and bank transfers", "INVALID_UTR", 400);
  }
  const cheque = input.chequeNumber?.trim() || null;
  if (input.mode === "cheque" && !cheque) {
    throw new AccountingError("Cheque number is required", "CHEQUE_REQUIRED", 400);
  }
  if (cheque && !/^[0-9A-Za-z-]{3,32}$/.test(cheque)) {
    throw new AccountingError("Invalid cheque number", "CHEQUE_REQUIRED", 400);
  }
  const idem = input.idempotencyKey?.trim() || null;

  try {
    return await db.transaction(async (tx) => {
      if (idem) {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${input.societyId + ":pay:" + idem}, 0))`);
        const [prior] = await tx
          .select()
          .from(payments)
          .where(and(eq(payments.societyId, input.societyId), eq(payments.idempotencyKey, idem)))
          .limit(1);
        if (prior) {
          if (prior.flatId !== input.flatId || money(prior.amount).cmp(amount) !== 0) {
            throw new AccountingError("idempotencyKey was already used for a different payment", "IDEMPOTENCY_CONFLICT", 409);
          }
          return { payment: prior, confirmation: null, replay: true };
        }
      }
      const locked = await lockFlats(tx, input.societyId, [input.flatId]);
      if (!locked.length) throw new AccountingError("Flat not found", "NOT_FOUND", 404);
      const acc = await getSystemAccounts(tx, input.societyId);
      const depositAccountId = await resolveDepositAccount(tx, input.societyId, input.mode, acc, input.depositAccountId);

      const [p] = await tx
        .insert(payments)
        .values({
          societyId: input.societyId,
          flatId: input.flatId,
          paymentMode: input.mode,
          amount: fmt(amount),
          paymentDate: input.paymentDate,
          utrReference: utr,
          chequeNumber: cheque,
          remarks: input.remarks?.trim().slice(0, 1000) || null,
          submittedByType: "staff",
          submittedById: input.userId,
          status: "pending_verification",
          depositAccountId,
          idempotencyKey: idem,
        })
        .returning();

      if (input.approveNow === false) return { payment: p, confirmation: null, replay: false };

      const confirmation = await confirmPaymentInTx(tx, {
        societyId: input.societyId,
        payment: p,
        postingDate: input.postingDate ?? input.paymentDate,
        depositAccountId,
        allocations: input.allocations,
        userId: input.userId,
      });
      await tx.insert(paymentVerifications).values({
        societyId: input.societyId,
        paymentId: p.id,
        decision: "approved",
        verifiedByUserId: input.userId,
        notes: "Recorded and approved at entry",
      });
      return { payment: confirmation.payment, confirmation, replay: false };
    });
  } catch (e) {
    if (isUniqueViolation(e, "payments_live_utr_uq")) {
      throw new AccountingError("This UTR / reference is already recorded for another payment", "DUPLICATE_UTR", 409);
    }
    throw e;
  }
}

// ---------------------------------------------------------------------------------------------
// Staff: approve / reject a pending submission.
// ---------------------------------------------------------------------------------------------

export async function verifyPayment(input: {
  societyId: string;
  userId: string;
  paymentId: string;
  decision: "approve" | "reject";
  notes?: string | null;
  postingDate?: string;
  depositAccountId?: string | null;
  allocations?: ExplicitAllocationInput[];
}) {
  return db.transaction(async (tx) => {
    const p = await lockPayment(tx, input.societyId, input.paymentId);
    if (p.paymentMode === "razorpay") {
      throw new AccountingError(
        "Online payments are confirmed by the gateway. Use 'Check with gateway' instead",
        "GATEWAY_PAYMENT",
        409
      );
    }
    if (p.status !== "pending_verification") {
      throw new AccountingError(`This payment is already ${p.status.replace("_", " ")}`, "INVALID_STATE", 409);
    }
    if (input.decision === "reject") {
      const notes = input.notes?.trim();
      if (!notes) throw new AccountingError("Give a reason for rejecting the payment", "REASON_REQUIRED", 400);
      const [updated] = await tx
        .update(payments)
        .set({ status: "rejected", failureReason: notes.slice(0, 1000), verifiedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(payments.societyId, input.societyId), eq(payments.id, p.id)))
        .returning();
      await tx.insert(paymentVerifications).values({
        societyId: input.societyId,
        paymentId: p.id,
        decision: "rejected",
        verifiedByUserId: input.userId,
        notes: notes.slice(0, 1000),
      });
      return { payment: updated, confirmation: null };
    }
    const confirmation = await confirmPaymentInTx(tx, {
      societyId: input.societyId,
      payment: p,
      postingDate: input.postingDate ?? p.paymentDate,
      depositAccountId: input.depositAccountId,
      allocations: input.allocations,
      userId: input.userId,
    });
    await tx.insert(paymentVerifications).values({
      societyId: input.societyId,
      paymentId: p.id,
      decision: "approved",
      verifiedByUserId: input.userId,
      notes: input.notes?.trim().slice(0, 1000) || null,
    });
    return { payment: confirmation.payment, confirmation };
  });
}

// ---------------------------------------------------------------------------------------------
// Advances: apply a flat's credit balance (excess payments) to its open dues.
// ---------------------------------------------------------------------------------------------

export async function applyAdvancesForFlatInTx(
  tx: DbTx,
  params: { societyId: string; flatId: string; date: string; userId?: string | null; acc?: SystemAccounts }
): Promise<{ applied: string; entries: number }> {
  const { societyId, flatId } = params;
  const acc = params.acc ?? (await getSystemAccounts(tx, societyId));
  const res = await tx.execute(sql`
    SELECT p.id, p.payment_date::text AS payment_date, p.amount::text AS amount,
           -- a payment can settle its amount plus the full-year discount it earned
           (payment_capacity(p.society_id, p.id) - COALESCE(SUM(a.allocated_amount) FILTER (WHERE a.reversed_at IS NULL), 0))::text AS remaining,
           COUNT(DISTINCT a.journal_entry_id) FILTER (WHERE a.allocation_type = 'advance') AS advance_entries
    FROM payments p
    LEFT JOIN payment_allocations a ON a.society_id = p.society_id AND a.payment_id = p.id
    WHERE p.society_id = ${societyId} AND p.flat_id = ${flatId} AND p.status = 'approved'
    GROUP BY p.id
    HAVING payment_capacity(p.society_id, p.id) - COALESCE(SUM(a.allocated_amount) FILTER (WHERE a.reversed_at IS NULL), 0) > 0
    ORDER BY p.payment_date, p.created_at`);
  const sources = res.rows as Array<{ id: string; payment_date: string; remaining: string; advance_entries: string | number }>;
  if (!sources.length) return { applied: "0.00", entries: 0 };

  let items = await flatOpenItems(tx, societyId, flatId, acc);
  let applied = money(0);
  let entries = 0;
  const [flat] = await getFlatLabels(tx, societyId, [flatId]);
  for (const src of sources) {
    const due = items.reduce((s, it) => s.plus(it.principalDue).plus(it.interestDue), money(0));
    if (due.lte(0)) break;
    const budget = money(src.remaining);
    const plan = planFifo(items, budget.lt(due) ? budget : due);
    const total = plan.totalPrincipal.plus(plan.totalInterest);
    if (total.lte(0)) continue;
    const date = params.date < src.payment_date ? src.payment_date : params.date;
    const seq = Number(src.advance_entries) + 1;
    const lines: JournalLineInput[] = [
      { accountId: acc.member_advances, debit: fmt(total), flatId, narration: `Flat ${flat?.label ?? ""} advance adjusted` },
    ];
    if (plan.totalInterest.gt(0)) lines.push({ accountId: acc.interest_receivable, credit: fmt(plan.totalInterest), flatId });
    if (plan.totalPrincipal.gt(0)) lines.push({ accountId: acc.maintenance_receivable, credit: fmt(plan.totalPrincipal), flatId });
    const { entry } = await postJournalEntry(
      {
        societyId,
        entryDate: date,
        description: `Advance of Flat ${flat?.label ?? ""} adjusted against maintenance dues`,
        sourceType: "advance_adjustment",
        sourceId: src.id,
        idempotencyKey: `advance:${src.id}:${seq}`,
        voucherSeries: "JV",
        createdByUserId: params.userId ?? null,
        lines,
      },
      tx
    );
    await tx.insert(paymentAllocations).values(
      plan.allocations.map((a) => ({
        societyId,
        paymentId: src.id,
        demandId: a.demandId,
        allocatedAmount: fmt(a.principal.plus(a.interest)),
        principalAmount: fmt(a.principal),
        interestAmount: fmt(a.interest),
        allocationType: "advance",
        journalEntryId: entry.id,
      }))
    );
    applied = applied.plus(total);
    entries++;
    items = await flatOpenItems(tx, societyId, flatId, acc);
  }
  return { applied: fmt(applied), entries };
}

export async function applyAdvances(input: { societyId: string; userId: string; date?: string; flatIds?: string[] }) {
  const date = input.date ?? todayIst();
  if (!isValidIsoDate(date)) throw new AccountingError("date must be YYYY-MM-DD", "INVALID_DATE", 400);
  // Flats that currently hold an advance.
  const acc = await getSystemAccounts(db, input.societyId);
  const res = await db.execute(sql`
    SELECT flat_id FROM journal_lines
    WHERE society_id = ${input.societyId} AND account_id = ${acc.member_advances} AND flat_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM journal_entries je WHERE je.society_id = journal_lines.society_id AND je.id = journal_lines.journal_entry_id AND je.status IN ('posted','reversed'))
    GROUP BY flat_id HAVING SUM(credit) - SUM(debit) > 0`);
  let flatIds = (res.rows as Array<{ flat_id: string }>).map((r) => r.flat_id);
  if (input.flatIds) flatIds = flatIds.filter((f) => input.flatIds!.includes(f));
  let applied = money(0);
  let entries = 0;
  for (const flatId of flatIds) {
    const r = await db.transaction(async (tx) => {
      await lockFlats(tx, input.societyId, [flatId]);
      return applyAdvancesForFlatInTx(tx, { societyId: input.societyId, flatId, date, userId: input.userId, acc });
    });
    applied = applied.plus(money(r.applied));
    entries += r.entries;
  }
  return { flatsChecked: flatIds.length, applied: fmt(applied), entries };
}

// ---------------------------------------------------------------------------------------------
// Reversal (bounced cheque, wrong entry, chargeback): mirror every journal the payment produced.
// ---------------------------------------------------------------------------------------------

export async function reversePayment(input: {
  societyId: string;
  userId: string;
  paymentId: string;
  reason: string;
  reversalDate?: string;
}) {
  const reason = input.reason?.trim();
  if (!reason) throw new AccountingError("A reason is required to reverse a payment", "REASON_REQUIRED", 400);
  return db.transaction(async (tx) => {
    const p = await lockPayment(tx, input.societyId, input.paymentId);
    if (p.status !== "approved") {
      throw new AccountingError("Only approved payments can be reversed", "INVALID_STATE", 409);
    }
    await lockFlats(tx, input.societyId, [p.flatId]);
    const date = input.reversalDate ?? todayIst();
    if (!isValidIsoDate(date)) throw new AccountingError("reversalDate must be YYYY-MM-DD", "INVALID_DATE", 400);

    // Advance applications funded by this payment are undone first (newest first).
    const adv = await tx
      .selectDistinct({ id: paymentAllocations.journalEntryId })
      .from(paymentAllocations)
      .where(
        and(
          eq(paymentAllocations.societyId, input.societyId),
          eq(paymentAllocations.paymentId, p.id),
          eq(paymentAllocations.allocationType, "advance"),
          isNull(paymentAllocations.reversedAt)
        )
      );
    const reversalIds: string[] = [];
    for (const a of adv) {
      if (!a.id) continue;
      const r = await reverseJournalEntry(
        { societyId: input.societyId, entryId: a.id, reversalDate: date, reason: `Payment reversed: ${reason}`, userId: input.userId },
        tx
      );
      reversalIds.push(r.entry.id);
    }
    const main = await reverseJournalEntry(
      { societyId: input.societyId, entryId: p.journalEntryId!, reversalDate: date, reason, userId: input.userId },
      tx
    );
    reversalIds.push(main.entry.id);

    await tx
      .update(paymentAllocations)
      .set({ reversedAt: new Date() })
      .where(
        and(
          eq(paymentAllocations.societyId, input.societyId),
          eq(paymentAllocations.paymentId, p.id),
          isNull(paymentAllocations.reversedAt)
        )
      );
    const [updated] = await tx
      .update(payments)
      .set({ status: "reversed", reversedAt: new Date(), reversalReason: reason.slice(0, 1000), updatedAt: new Date() })
      .where(and(eq(payments.societyId, input.societyId), eq(payments.id, p.id)))
      .returning();
    await tx
      .update(receipts)
      .set({ status: "cancelled", cancelledAt: new Date() })
      .where(and(eq(receipts.societyId, input.societyId), eq(receipts.paymentId, p.id)));
    // A full-year discount that relied on this money goes too.
    reversalIds.push(
      ...(await reverseYearDiscountsInTx(tx, { societyId: input.societyId, payment: p, date, reason, userId: input.userId }))
    );
    return { payment: updated, reversalEntryIds: reversalIds };
  });
}

// ---------------------------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------------------------

export async function listPayments(params: {
  societyId: string;
  status?: string;
  flatId?: string;
  mode?: string;
  limit?: number;
}) {
  const where: SQL[] = [eq(payments.societyId, params.societyId)];
  if (params.status) where.push(eq(payments.status, params.status));
  if (params.flatId) where.push(eq(payments.flatId, params.flatId));
  if (params.mode) where.push(eq(payments.paymentMode, params.mode));
  const rows = await db
    .select({
      payment: payments,
      receiptId: receipts.id,
      receiptNumber: receipts.receiptNumber,
      receiptStatus: receipts.status,
    })
    .from(payments)
    .leftJoin(receipts, and(eq(receipts.societyId, payments.societyId), eq(receipts.paymentId, payments.id)))
    .where(and(...where))
    .orderBy(desc(payments.createdAt))
    .limit(Math.min(params.limit ?? 200, 500));
  const labels = new Map(
    (await getFlatLabels(db, params.societyId, [...new Set(rows.map((r) => r.payment.flatId))])).map((f) => [f.id, f.label])
  );
  return rows.map((r) => ({
    ...publicPayment(r.payment),
    flatLabel: labels.get(r.payment.flatId) ?? "",
    receiptId: r.receiptId,
    receiptNumber: r.receiptNumber,
    receiptStatus: r.receiptStatus,
  }));
}

/** Strips internal-only fields. */
export function publicPayment(p: Payment) {
  return {
    id: p.id,
    flatId: p.flatId,
    paymentMode: p.paymentMode,
    paymentMethodId: p.paymentMethodId,
    amount: p.amount,
    paymentDate: p.paymentDate,
    utrReference: p.utrReference,
    chequeNumber: p.chequeNumber,
    remarks: p.remarks,
    submittedByType: p.submittedByType,
    status: p.status,
    failureReason: p.failureReason,
    gatewayOrderId: p.gatewayOrderId,
    gatewayPaymentId: p.gatewayPaymentId,
    journalEntryId: p.journalEntryId,
    verifiedAt: p.verifiedAt,
    reversedAt: p.reversedAt,
    reversalReason: p.reversalReason,
    createdAt: p.createdAt,
  };
}

export async function getPaymentDetail(societyId: string, paymentId: string, flatId?: string) {
  const where = [eq(payments.societyId, societyId), eq(payments.id, paymentId)];
  if (flatId) where.push(eq(payments.flatId, flatId));
  const [p] = await db.select().from(payments).where(and(...where)).limit(1);
  if (!p) throw new AccountingError("Payment not found", "NOT_FOUND", 404);
  const [allocs, [receipt], verifications, [flat], yearDiscount] = await Promise.all([
    db
      .select({
        allocation: paymentAllocations,
        demandNumber: maintenanceDemands.demandNumber,
        billingMonth: maintenanceDemands.billingMonth,
        billingYear: maintenanceDemands.billingYear,
        periodMonths: maintenanceDemands.periodMonths,
      })
      .from(paymentAllocations)
      .leftJoin(
        maintenanceDemands,
        and(eq(maintenanceDemands.societyId, paymentAllocations.societyId), eq(maintenanceDemands.id, paymentAllocations.demandId))
      )
      .where(and(eq(paymentAllocations.societyId, societyId), eq(paymentAllocations.paymentId, p.id)))
      .orderBy(paymentAllocations.createdAt),
    db.select().from(receipts).where(and(eq(receipts.societyId, societyId), eq(receipts.paymentId, p.id))).limit(1),
    flatId
      ? Promise.resolve([])
      : db
          .select()
          .from(paymentVerifications)
          .where(and(eq(paymentVerifications.societyId, societyId), eq(paymentVerifications.paymentId, p.id)))
          .orderBy(desc(paymentVerifications.verifiedAt)),
    getFlatLabels(db, societyId, [p.flatId]),
    discountOfPayment(societyId, p.id),
  ]);
  const activeAllocated = allocs
    .filter((a) => !a.allocation.reversedAt)
    .reduce((s, a) => s.plus(money(a.allocation.allocatedAmount)), money(0));
  return {
    payment: { ...publicPayment(p), flatLabel: flat?.label ?? "" },
    allocations: allocs.map((a) => ({
      id: a.allocation.id,
      demandId: a.allocation.demandId,
      demandNumber: a.demandNumber,
      billingMonth: a.billingMonth,
      billingYear: a.billingYear,
      periodLabel: a.demandNumber ? periodLabel(a.billingYear!, a.billingMonth!, a.periodMonths!) : null,
      amount: a.allocation.allocatedAmount,
      principal: a.allocation.principalAmount,
      interest: a.allocation.interestAmount,
      type: a.allocation.allocationType,
      reversed: !!a.allocation.reversedAt,
      createdAt: a.allocation.createdAt,
    })),
    unallocated:
      p.status === "approved" ? fmt(money(p.amount).plus(money(yearDiscount?.amount ?? "0")).minus(activeAllocated)) : "0.00",
    /** Full-year discount this payment earned, if it still stands. */
    yearDiscount,
    receipt: receipt ?? null,
    verifications,
  };
}

export function newPaymentId(): string {
  return randomUUID();
}
