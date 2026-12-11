import { and, asc, eq, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { vendors } from "@/db/schema";
import { AccountingError } from "@/lib/accounting/errors";
import { money } from "@/lib/accounting/money";
import { logSocietyAction } from "@/lib/audit";
import { todayIst } from "@/lib/services/collections/common";
import { assertDebitAccount, cleanText, getExpenseSystemAccounts } from "./common";

export type Vendor = typeof vendors.$inferSelect;

export interface VendorFields {
  name?: string;
  contactPerson?: string | null;
  phone?: string | null;
  email?: string | null;
  gstin?: string | null;
  pan?: string | null;
  address?: string | null;
  bankAccountName?: string | null;
  bankAccountNumber?: string | null;
  bankIfsc?: string | null;
  upiId?: string | null;
  defaultAccountId?: string | null;
  notes?: string | null;
}

const GSTIN_RE = /^[0-9]{2}[A-Z0-9]{10}[0-9A-Z]{3}$/;
const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const UPI_RE = /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z][a-zA-Z0-9]{1,64}$/;
const ACCOUNT_NO_RE = /^[0-9A-Za-z]{6,34}$/;
const CODE_RE = /^[A-Z0-9_-]{1,32}$/;

/** Normalises + validates the optional vendor fields. Only keys present in `f` are returned. */
async function normaliseFields(societyId: string, f: VendorFields) {
  const out: Partial<typeof vendors.$inferInsert> = {};
  if (f.name !== undefined) {
    const name = f.name.trim();
    if (!name) throw new AccountingError("Vendor name is required", "INVALID_VENDOR", 400);
    out.name = name.slice(0, 255);
  }
  if (f.contactPerson !== undefined) out.contactPerson = cleanText(f.contactPerson, 255);
  if (f.phone !== undefined) out.phone = cleanText(f.phone, 32);
  if (f.email !== undefined) {
    const e = cleanText(f.email, 255);
    if (e && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new AccountingError("Invalid email", "INVALID_VENDOR", 400);
    out.email = e;
  }
  if (f.gstin !== undefined) {
    const g = cleanText(f.gstin, 32)?.toUpperCase() ?? null;
    if (g && !GSTIN_RE.test(g)) throw new AccountingError("GSTIN must be 15 characters (e.g. 27ABCDE1234F1Z5)", "INVALID_VENDOR", 400);
    out.gstin = g;
  }
  if (f.pan !== undefined) {
    const p = cleanText(f.pan, 16)?.toUpperCase() ?? null;
    if (p && !PAN_RE.test(p)) throw new AccountingError("PAN must look like ABCDE1234F", "INVALID_VENDOR", 400);
    out.pan = p;
  }
  if (f.address !== undefined) out.address = cleanText(f.address, 1000);
  if (f.bankAccountName !== undefined) out.bankAccountName = cleanText(f.bankAccountName, 255);
  if (f.bankAccountNumber !== undefined) {
    const n = cleanText(f.bankAccountNumber, 34)?.replace(/\s+/g, "") ?? null;
    if (n && !ACCOUNT_NO_RE.test(n)) throw new AccountingError("Bank account number must be 6–34 letters/digits", "INVALID_VENDOR", 400);
    out.bankAccountNumber = n;
  }
  if (f.bankIfsc !== undefined) {
    const i = cleanText(f.bankIfsc, 11)?.toUpperCase() ?? null;
    if (i && !IFSC_RE.test(i)) throw new AccountingError("IFSC must look like HDFC0001234", "INVALID_VENDOR", 400);
    out.bankIfsc = i;
  }
  if (f.upiId !== undefined) {
    const u = cleanText(f.upiId, 128);
    if (u && !UPI_RE.test(u)) throw new AccountingError("UPI ID must look like name@bank", "INVALID_VENDOR", 400);
    out.upiId = u;
  }
  if (f.defaultAccountId !== undefined) {
    if (f.defaultAccountId) {
      const { account } = await assertDebitAccount(db, societyId, f.defaultAccountId, null).catch((e) => {
        if (e instanceof AccountingError && e.code === "FUND_REQUIRED") {
          throw new AccountingError("A fund ledger cannot be a vendor's default expense account", "INVALID_ACCOUNT", 422);
        }
        throw e;
      });
      out.defaultAccountId = account.id;
    } else {
      out.defaultAccountId = null;
    }
  }
  if (f.notes !== undefined) out.notes = cleanText(f.notes, 2000);
  return out;
}

export async function createVendor(input: VendorFields & { societyId: string; userId: string; code: string; name: string }) {
  const code = input.code.trim().toUpperCase();
  if (!CODE_RE.test(code)) throw new AccountingError("Vendor code must be 1–32 letters, digits, - or _", "INVALID_VENDOR", 400);
  const fields = await normaliseFields(input.societyId, input);
  const [dup] = await db
    .select({ id: vendors.id })
    .from(vendors)
    .where(and(eq(vendors.societyId, input.societyId), eq(vendors.code, code)))
    .limit(1);
  if (dup) throw new AccountingError(`Vendor code ${code} already exists`, "DUPLICATE_CODE", 409);
  const [row] = await db
    .insert(vendors)
    .values({ ...fields, name: fields.name!, societyId: input.societyId, code })
    .returning();
  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.userId,
    action: "expenses.vendor.create",
    entityType: "vendors",
    entityId: row.id,
    metadata: { code },
  });
  return row;
}

export async function updateVendor(
  input: VendorFields & { societyId: string; userId: string; vendorId: string; code?: string; isActive?: boolean }
) {
  const [existing] = await db
    .select()
    .from(vendors)
    .where(and(eq(vendors.societyId, input.societyId), eq(vendors.id, input.vendorId)))
    .limit(1);
  if (!existing) throw new AccountingError("Vendor not found", "NOT_FOUND", 404);
  const set = await normaliseFields(input.societyId, input);
  if (input.code !== undefined) {
    const code = input.code.trim().toUpperCase();
    if (!CODE_RE.test(code)) throw new AccountingError("Vendor code must be 1–32 letters, digits, - or _", "INVALID_VENDOR", 400);
    if (code !== existing.code) {
      const [dup] = await db
        .select({ id: vendors.id })
        .from(vendors)
        .where(and(eq(vendors.societyId, input.societyId), eq(vendors.code, code), ne(vendors.id, existing.id)))
        .limit(1);
      if (dup) throw new AccountingError(`Vendor code ${code} already exists`, "DUPLICATE_CODE", 409);
      set.code = code;
    }
  }
  if (input.isActive !== undefined) set.isActive = input.isActive;
  if (Object.keys(set).length === 0) return existing;
  const [row] = await db
    .update(vendors)
    .set({ ...set, updatedAt: new Date() })
    .where(and(eq(vendors.societyId, input.societyId), eq(vendors.id, existing.id)))
    .returning();
  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.userId,
    action: input.isActive === false && existing.isActive ? "expenses.vendor.deactivate" : "expenses.vendor.update",
    entityType: "vendors",
    entityId: row.id,
    metadata: { fields: Object.keys(set) },
  });
  return row;
}

export async function getVendor(societyId: string, vendorId: string): Promise<Vendor | null> {
  const [v] = await db
    .select()
    .from(vendors)
    .where(and(eq(vendors.societyId, societyId), eq(vendors.id, vendorId)))
    .limit(1);
  return v ?? null;
}

export interface VendorBalanceRow {
  vendorId: string;
  /** Sundry Creditors balance for the vendor (credit − debit): > 0 we owe them, < 0 they hold our advance. */
  ledgerBalance: string;
  /** Approved, uncancelled vendor bills not yet settled by payments. */
  outstandingBills: string;
  openBillCount: number;
  overdueAmount: string;
  /** Payment money not yet applied to any bill. */
  unallocatedPayments: string;
}

/**
 * Per-vendor payables, from the ledger (source of truth; honours `asOf`) and from bills/payments
 * (current document view; `asOf` only moves the overdue cut-off).
 */
export async function vendorBalances(societyId: string, asOf?: string): Promise<Map<string, VendorBalanceRow>> {
  const sys = await getExpenseSystemAccounts(db, societyId);
  const ledger = await db.execute(sql`
    SELECT l.vendor_id, COALESCE(SUM(l.credit),0) - COALESCE(SUM(l.debit),0) AS bal
    FROM journal_lines l
    JOIN journal_entries e ON e.society_id = l.society_id AND e.id = l.journal_entry_id
    WHERE l.society_id = ${societyId} AND l.account_id = ${sys.sundry_creditors} AND l.vendor_id IS NOT NULL
      AND e.status IN ('posted','reversed') ${asOf ? sql`AND l.entry_date <= ${asOf}` : sql``}
    GROUP BY l.vendor_id`);
  const today = todayIst();
  const bills = await db.execute(sql`
    SELECT b.vendor_id,
           SUM(b.total_amount - COALESCE(a.paid, 0)) AS outstanding,
           COUNT(*) FILTER (WHERE b.total_amount - COALESCE(a.paid, 0) > 0) AS open_count,
           COALESCE(SUM(b.total_amount - COALESCE(a.paid, 0)) FILTER (WHERE b.due_date < ${asOf ?? today}), 0) AS overdue
    FROM bills b
    LEFT JOIN (
      SELECT bill_id, SUM(amount) AS paid FROM vendor_payment_allocations
      WHERE society_id = ${societyId} AND reversed_at IS NULL GROUP BY bill_id
    ) a ON a.bill_id = b.id
    WHERE b.society_id = ${societyId} AND b.bill_type = 'vendor_bill'
      AND b.status IN ('approved','partially_paid','paid')
    GROUP BY b.vendor_id`);
  const unalloc = await db.execute(sql`
    SELECT p.vendor_id, SUM(p.amount - COALESCE(a.alloc, 0)) AS unallocated
    FROM vendor_payments p
    LEFT JOIN (
      SELECT vendor_payment_id, SUM(amount) AS alloc FROM vendor_payment_allocations
      WHERE society_id = ${societyId} AND reversed_at IS NULL GROUP BY vendor_payment_id
    ) a ON a.vendor_payment_id = p.id
    WHERE p.society_id = ${societyId} AND p.status = 'posted'
    GROUP BY p.vendor_id`);

  const out = new Map<string, VendorBalanceRow>();
  const row = (id: string) => {
    if (!out.has(id)) {
      out.set(id, {
        vendorId: id,
        ledgerBalance: "0.00",
        outstandingBills: "0.00",
        openBillCount: 0,
        overdueAmount: "0.00",
        unallocatedPayments: "0.00",
      });
    }
    return out.get(id)!;
  };
  const m = (v: unknown) => money(String(v ?? "0")).toFixed(2);
  for (const r of ledger.rows as Array<{ vendor_id: string; bal: string }>) row(r.vendor_id).ledgerBalance = m(r.bal);
  for (const r of bills.rows as Array<{ vendor_id: string; outstanding: string; open_count: string; overdue: string }>) {
    const x = row(r.vendor_id);
    x.outstandingBills = m(r.outstanding);
    x.openBillCount = Number(r.open_count);
    x.overdueAmount = m(r.overdue);
  }
  for (const r of unalloc.rows as Array<{ vendor_id: string; unallocated: string }>) {
    row(r.vendor_id).unallocatedPayments = m(r.unallocated);
  }
  return out;
}

export async function listVendorsWithBalances(societyId: string, opts: { includeInactive?: boolean } = {}) {
  const where = [eq(vendors.societyId, societyId)];
  if (!opts.includeInactive) where.push(eq(vendors.isActive, true));
  const list = await db.select().from(vendors).where(and(...where)).orderBy(asc(vendors.name));
  const balances = await vendorBalances(societyId);
  return list.map((v) => {
    const b = balances.get(v.id);
    return {
      ...v,
      ledgerBalance: b?.ledgerBalance ?? "0.00",
      outstandingBills: b?.outstandingBills ?? "0.00",
      openBillCount: b?.openBillCount ?? 0,
      overdueAmount: b?.overdueAmount ?? "0.00",
      unallocatedPayments: b?.unallocatedPayments ?? "0.00",
    };
  });
}
