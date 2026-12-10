import { and, asc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { payments, societyBankAccounts, societyPaymentGateways, societyPaymentMethods } from "@/db/schema";
import { AccountingError, isUniqueViolation } from "@/lib/accounting/errors";
import { encryptSecret, isSecretsKeyConfigured } from "@/lib/crypto/secrets";

// ---------------------------------------------------------------------------------------------
// Bank accounts (where residents send NEFT/IMPS/RTGS)
// ---------------------------------------------------------------------------------------------

export interface BankAccountInput {
  bankName: string;
  branchName?: string | null;
  accountName: string;
  accountNumber: string;
  ifscCode: string;
  accountType?: "savings" | "current";
  isPrimary?: boolean;
  isActive?: boolean;
}

export const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;
export const ACCOUNT_NO_RE = /^[0-9]{6,18}$/;
export const UPI_ID_RE = /^[a-zA-Z0-9._-]{2,256}@[a-zA-Z][a-zA-Z0-9]{1,63}$/;

function mask(accountNumber: string) {
  return `XXXX${accountNumber.slice(-4)}`;
}

export async function listBankAccounts(societyId: string) {
  return db
    .select()
    .from(societyBankAccounts)
    .where(eq(societyBankAccounts.societyId, societyId))
    .orderBy(asc(societyBankAccounts.createdAt));
}

export async function createBankAccount(societyId: string, input: BankAccountInput) {
  const accountNumber = input.accountNumber.replace(/\s+/g, "");
  const ifsc = input.ifscCode.trim().toUpperCase();
  if (!ACCOUNT_NO_RE.test(accountNumber)) throw new AccountingError("Account number must be 6–18 digits", "INVALID_ACCOUNT_NO", 400);
  if (!IFSC_RE.test(ifsc)) throw new AccountingError("IFSC must look like SBIN0001234", "INVALID_IFSC", 400);
  return db.transaction(async (tx) => {
    if (input.isPrimary) {
      await tx.update(societyBankAccounts).set({ isPrimary: false }).where(eq(societyBankAccounts.societyId, societyId));
    }
    const [row] = await tx
      .insert(societyBankAccounts)
      .values({
        societyId,
        bankName: input.bankName.trim(),
        branchName: input.branchName?.trim() || null,
        accountName: input.accountName.trim(),
        accountNumber,
        accountNumberMasked: mask(accountNumber),
        ifscCode: ifsc,
        accountType: input.accountType ?? "savings",
        isPrimary: !!input.isPrimary,
      })
      .returning();
    return row;
  });
}

export async function updateBankAccount(societyId: string, id: string, input: Partial<BankAccountInput>) {
  const set: Partial<typeof societyBankAccounts.$inferInsert> = { updatedAt: new Date() };
  if (input.bankName !== undefined) set.bankName = input.bankName.trim();
  if (input.branchName !== undefined) set.branchName = input.branchName?.trim() || null;
  if (input.accountName !== undefined) set.accountName = input.accountName.trim();
  if (input.accountType !== undefined) set.accountType = input.accountType;
  if (input.isActive !== undefined) set.isActive = input.isActive;
  if (input.accountNumber !== undefined) {
    const n = input.accountNumber.replace(/\s+/g, "");
    if (!ACCOUNT_NO_RE.test(n)) throw new AccountingError("Account number must be 6–18 digits", "INVALID_ACCOUNT_NO", 400);
    set.accountNumber = n;
    set.accountNumberMasked = mask(n);
  }
  if (input.ifscCode !== undefined) {
    const ifsc = input.ifscCode.trim().toUpperCase();
    if (!IFSC_RE.test(ifsc)) throw new AccountingError("IFSC must look like SBIN0001234", "INVALID_IFSC", 400);
    set.ifscCode = ifsc;
  }
  return db.transaction(async (tx) => {
    if (input.isPrimary) {
      await tx.update(societyBankAccounts).set({ isPrimary: false }).where(eq(societyBankAccounts.societyId, societyId));
      set.isPrimary = true;
    } else if (input.isPrimary === false) {
      set.isPrimary = false;
    }
    const [row] = await tx
      .update(societyBankAccounts)
      .set(set)
      .where(and(eq(societyBankAccounts.societyId, societyId), eq(societyBankAccounts.id, id)))
      .returning();
    if (!row) throw new AccountingError("Bank account not found", "NOT_FOUND", 404);
    return row;
  });
}

// ---------------------------------------------------------------------------------------------
// Payment methods shown to residents (UPI QR / UPI ID, bank transfer)
// ---------------------------------------------------------------------------------------------

export interface MethodInput {
  methodType: "upi_qr" | "bank_transfer";
  label: string;
  upiId?: string | null;
  payeeName?: string | null;
  bankAccountId?: string | null;
  instructions?: string | null;
  displayOrder?: number;
  isActive?: boolean;
}

export async function listPaymentMethods(societyId: string, opts: { activeOnly?: boolean } = {}) {
  const rows = await db
    .select({ method: societyPaymentMethods, bank: societyBankAccounts })
    .from(societyPaymentMethods)
    .leftJoin(
      societyBankAccounts,
      and(eq(societyBankAccounts.societyId, societyPaymentMethods.societyId), eq(societyBankAccounts.id, societyPaymentMethods.bankAccountId))
    )
    .where(
      and(
        eq(societyPaymentMethods.societyId, societyId),
        ...(opts.activeOnly ? [eq(societyPaymentMethods.isActive, true)] : [])
      )
    )
    .orderBy(asc(societyPaymentMethods.displayOrder), asc(societyPaymentMethods.createdAt));
  return rows
    .filter((r) => !opts.activeOnly || r.method.methodType !== "bank_transfer" || (r.bank && r.bank.isActive))
    .map((r) => ({
      id: r.method.id,
      methodType: r.method.methodType as "upi_qr" | "bank_transfer",
      label: r.method.label,
      upiId: r.method.upiId,
      payeeName: r.method.payeeName,
      hasQr: !!r.method.qrImageObjectKey,
      /** Changes whenever the method is edited: appended to the QR image URL so a replaced QR isn't served from cache. */
      qrVersion: r.method.updatedAt ? new Date(r.method.updatedAt).getTime() : 0,
      instructions: r.method.instructions,
      displayOrder: r.method.displayOrder,
      isActive: r.method.isActive,
      bankAccount: r.bank
        ? {
            id: r.bank.id,
            bankName: r.bank.bankName,
            branchName: r.bank.branchName,
            accountName: r.bank.accountName,
            accountNumber: r.bank.accountNumber ?? r.bank.accountNumberMasked,
            accountType: r.bank.accountType,
            ifscCode: r.bank.ifscCode,
          }
        : null,
    }));
}

async function validateMethod(societyId: string, m: MethodInput) {
  if (m.methodType === "upi_qr") {
    if (m.upiId && !UPI_ID_RE.test(m.upiId.trim())) {
      throw new AccountingError("UPI ID should look like societyname@okhdfcbank", "INVALID_UPI", 400);
    }
  } else {
    if (!m.bankAccountId) throw new AccountingError("Choose the bank account for transfers", "BANK_REQUIRED", 400);
    const [b] = await db
      .select({ id: societyBankAccounts.id })
      .from(societyBankAccounts)
      .where(and(eq(societyBankAccounts.societyId, societyId), eq(societyBankAccounts.id, m.bankAccountId)))
      .limit(1);
    if (!b) throw new AccountingError("Bank account not found", "BANK_REQUIRED", 422);
  }
}

export async function createPaymentMethod(
  societyId: string,
  input: MethodInput,
  opts: { id?: string; qrObjectKey?: string | null } = {}
) {
  await validateMethod(societyId, input);
  if (input.methodType === "upi_qr" && !input.upiId?.trim() && !opts.qrObjectKey) {
    throw new AccountingError("Add a UPI ID, a QR code image, or both", "UPI_REQUIRED", 400);
  }
  const [row] = await db
    .insert(societyPaymentMethods)
    .values({
      ...(opts.id ? { id: opts.id } : {}),
      societyId,
      methodType: input.methodType,
      label: input.label.trim(),
      upiId: input.methodType === "upi_qr" ? input.upiId?.trim() || null : null,
      payeeName: input.payeeName?.trim() || null,
      qrImageObjectKey: input.methodType === "upi_qr" ? opts.qrObjectKey ?? null : null,
      bankAccountId: input.methodType === "bank_transfer" ? input.bankAccountId! : null,
      instructions: input.instructions?.trim() || null,
      displayOrder: input.displayOrder ?? 0,
      isActive: input.isActive ?? true,
    })
    .returning();
  return row;
}

export async function getPaymentMethodRow(societyId: string, id: string) {
  const [m] = await db
    .select()
    .from(societyPaymentMethods)
    .where(and(eq(societyPaymentMethods.societyId, societyId), eq(societyPaymentMethods.id, id)))
    .limit(1);
  if (!m) throw new AccountingError("Payment method not found", "NOT_FOUND", 404);
  return m;
}

export async function updatePaymentMethod(
  societyId: string,
  id: string,
  input: Partial<MethodInput>,
  opts: { qrObjectKey?: string | null } = {}
) {
  const cur = await getPaymentMethodRow(societyId, id);
  const merged: MethodInput = {
    methodType: cur.methodType as MethodInput["methodType"],
    label: input.label ?? cur.label,
    upiId: input.upiId !== undefined ? input.upiId : cur.upiId,
    payeeName: input.payeeName !== undefined ? input.payeeName : cur.payeeName,
    bankAccountId: input.bankAccountId !== undefined ? input.bankAccountId : cur.bankAccountId,
    instructions: input.instructions !== undefined ? input.instructions : cur.instructions,
  };
  await validateMethod(societyId, merged);
  const qrKey = opts.qrObjectKey !== undefined ? opts.qrObjectKey : cur.qrImageObjectKey;
  if (merged.methodType === "upi_qr" && !merged.upiId?.trim() && !qrKey) {
    throw new AccountingError("A UPI method needs a UPI ID or a QR code image", "UPI_REQUIRED", 400);
  }
  const [row] = await db
    .update(societyPaymentMethods)
    .set({
      label: merged.label.trim(),
      upiId: merged.methodType === "upi_qr" ? merged.upiId?.trim() || null : null,
      payeeName: merged.payeeName?.trim() || null,
      bankAccountId: merged.methodType === "bank_transfer" ? merged.bankAccountId : null,
      instructions: merged.instructions?.trim() || null,
      qrImageObjectKey: merged.methodType === "upi_qr" ? qrKey : null,
      ...(input.displayOrder !== undefined ? { displayOrder: input.displayOrder } : {}),
      ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(societyPaymentMethods.societyId, societyId), eq(societyPaymentMethods.id, id)))
    .returning();
  return row;
}

/** Removes a method; if payments already reference it, it is deactivated instead (history stays intact). */
export async function deletePaymentMethod(societyId: string, id: string): Promise<"deleted" | "deactivated"> {
  await getPaymentMethodRow(societyId, id);
  const [{ n }] = (
    await db.execute(sql`SELECT COUNT(*)::int AS n FROM payments WHERE society_id = ${societyId} AND payment_method_id = ${id}`)
  ).rows as Array<{ n: number }>;
  if (n > 0) {
    await db
      .update(societyPaymentMethods)
      .set({ isActive: false, updatedAt: new Date() })
      .where(and(eq(societyPaymentMethods.societyId, societyId), eq(societyPaymentMethods.id, id)));
    return "deactivated";
  }
  await db.delete(societyPaymentMethods).where(and(eq(societyPaymentMethods.societyId, societyId), eq(societyPaymentMethods.id, id)));
  return "deleted";
}

// ---------------------------------------------------------------------------------------------
// Razorpay (optional; the society's OWN account — the platform never touches the money)
// ---------------------------------------------------------------------------------------------

export const RZP_KEY_RE = /^rzp_(test|live)_[A-Za-z0-9]{6,40}$/;

function maskKey(keyId: string) {
  return keyId.length > 12 ? `${keyId.slice(0, 9)}…${keyId.slice(-4)}` : keyId;
}

export function webhookUrlFor(societyId: string): string {
  const base = (process.env.APP_URL || "http://localhost:3000").replace(/\/$/, "");
  return `${base}/api/webhooks/razorpay/${societyId}`;
}

export async function getGatewayRow(societyId: string) {
  const [g] = await db
    .select()
    .from(societyPaymentGateways)
    .where(and(eq(societyPaymentGateways.societyId, societyId), eq(societyPaymentGateways.provider, "razorpay")))
    .limit(1);
  return g ?? null;
}

/** Safe view for the admin UI: never includes secrets (they are write-only). */
export async function getGatewayStatus(societyId: string) {
  const g = await getGatewayRow(societyId);
  return {
    provider: "razorpay" as const,
    configured: !!g,
    isActive: !!g?.isActive,
    keyIdMasked: g ? maskKey(g.keyId) : null,
    mode: g ? (g.keyId.startsWith("rzp_live_") ? "live" : "test") : null,
    webhookUrl: webhookUrlFor(societyId),
    webhookEvents: ["payment.captured", "payment.failed", "order.paid"],
    encryptionReady: isSecretsKeyConfigured(),
    updatedAt: g?.updatedAt ?? null,
  };
}

export async function saveGateway(
  societyId: string,
  userId: string,
  input: { keyId: string; keySecret?: string | null; webhookSecret?: string | null; isActive?: boolean }
) {
  const keyId = input.keyId.trim();
  if (!RZP_KEY_RE.test(keyId)) {
    throw new AccountingError("Key ID should look like rzp_live_XXXXXXXX or rzp_test_XXXXXXXX", "INVALID_KEY", 400);
  }
  const keySecret = input.keySecret?.trim() || null;
  const webhookSecret = input.webhookSecret?.trim() || null;
  for (const [label, v] of [["Key secret", keySecret], ["Webhook secret", webhookSecret]] as const) {
    if (v && (v.length < 8 || v.length > 128)) throw new AccountingError(`${label} must be 8–128 characters`, "INVALID_SECRET", 400);
  }
  const existing = await getGatewayRow(societyId);
  if (!existing && (!keySecret || !webhookSecret)) {
    throw new AccountingError("Key secret and webhook secret are both required the first time", "SECRET_REQUIRED", 400);
  }
  if (existing && existing.keyId !== keyId && !keySecret) {
    throw new AccountingError("Enter the key secret for the new Key ID", "SECRET_REQUIRED", 400);
  }
  const values = {
    keyId,
    ...(keySecret ? { keySecretEncrypted: encryptSecret(keySecret) } : {}),
    ...(webhookSecret ? { webhookSecretEncrypted: encryptSecret(webhookSecret) } : {}),
    isActive: input.isActive ?? existing?.isActive ?? true,
    updatedByUserId: userId,
    updatedAt: new Date(),
  };
  try {
    if (existing) {
      await db.update(societyPaymentGateways).set(values).where(eq(societyPaymentGateways.id, existing.id));
    } else {
      await db.insert(societyPaymentGateways).values({
        societyId,
        provider: "razorpay",
        keyId,
        keySecretEncrypted: values.keySecretEncrypted!,
        webhookSecretEncrypted: values.webhookSecretEncrypted!,
        isActive: values.isActive,
        updatedByUserId: userId,
      });
    }
  } catch (e) {
    if (isUniqueViolation(e)) throw new AccountingError("Razorpay is already configured; refresh and try again", "DUPLICATE", 409);
    throw e;
  }
  return getGatewayStatus(societyId);
}

export async function setGatewayActive(societyId: string, userId: string, isActive: boolean) {
  const g = await getGatewayRow(societyId);
  if (!g) throw new AccountingError("Razorpay is not configured", "NOT_FOUND", 404);
  await db
    .update(societyPaymentGateways)
    .set({ isActive, updatedByUserId: userId, updatedAt: new Date() })
    .where(eq(societyPaymentGateways.id, g.id));
  return getGatewayStatus(societyId);
}

export async function removeGateway(societyId: string) {
  const [{ n }] = (
    await db.execute(sql`SELECT COUNT(*)::int AS n FROM ${payments} WHERE society_id = ${societyId} AND status = 'initiated'`)
  ).rows as Array<{ n: number }>;
  await db
    .delete(societyPaymentGateways)
    .where(and(eq(societyPaymentGateways.societyId, societyId), eq(societyPaymentGateways.provider, "razorpay")));
  return { removed: true, openCheckouts: n };
}
