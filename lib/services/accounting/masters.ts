import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { chartOfAccounts, societyFunds, vendors } from "@/db/schema";
import { AccountingError } from "@/lib/accounting/errors";
import { logSocietyAction } from "@/lib/audit";

/** Vendors and funds are the vendor_id / fund_id subledger dimensions. */

export async function listVendors(societyId: string) {
  return db.select().from(vendors).where(eq(vendors.societyId, societyId)).orderBy(asc(vendors.name));
}

export async function createVendor(input: {
  societyId: string;
  code: string;
  name: string;
  contactPerson?: string;
  phone?: string;
  email?: string;
  gstin?: string;
  pan?: string;
  address?: string;
  userId: string;
}) {
  const code = input.code.trim().toUpperCase();
  const [dup] = await db
    .select({ id: vendors.id })
    .from(vendors)
    .where(and(eq(vendors.societyId, input.societyId), eq(vendors.code, code)))
    .limit(1);
  if (dup) throw new AccountingError(`Vendor code ${code} already exists`, "DUPLICATE_CODE", 409);
  const [row] = await db
    .insert(vendors)
    .values({
      societyId: input.societyId,
      code,
      name: input.name.trim(),
      contactPerson: input.contactPerson?.trim() || null,
      phone: input.phone?.trim() || null,
      email: input.email?.trim() || null,
      gstin: input.gstin?.trim().toUpperCase() || null,
      pan: input.pan?.trim().toUpperCase() || null,
      address: input.address?.trim() || null,
    })
    .returning();
  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.userId,
    action: "accounting.vendor.create",
    entityType: "vendors",
    entityId: row.id,
    metadata: { code },
  });
  return row;
}

export async function listFunds(societyId: string) {
  return db
    .select()
    .from(societyFunds)
    .where(eq(societyFunds.societyId, societyId))
    .orderBy(asc(societyFunds.name));
}

export async function createFund(input: {
  societyId: string;
  code: string;
  name: string;
  fundType: "sinking" | "repairs" | "reserve" | "other";
  controlAccountId: string;
  userId: string;
}) {
  const code = input.code.trim().toUpperCase();
  const fund = await db.transaction(async (tx) => {
    const [acc] = await tx
      .select()
      .from(chartOfAccounts)
      .where(
        and(eq(chartOfAccounts.societyId, input.societyId), eq(chartOfAccounts.id, input.controlAccountId))
      )
      .limit(1);
    if (!acc) throw new AccountingError("Control account not found", "ACCOUNT_NOT_FOUND", 422);
    if (acc.isGroup || !acc.isActive) {
      throw new AccountingError("Control account must be an active, non-group account", "INVALID_ACCOUNT", 422);
    }
    if (!acc.requiresFund) {
      throw new AccountingError(
        "Control account must be flagged requires_fund so fund-wise balances are tracked",
        "ACCOUNT_NOT_FUND_CONTROL",
        422
      );
    }
    const [dup] = await tx
      .select({ id: societyFunds.id })
      .from(societyFunds)
      .where(and(eq(societyFunds.societyId, input.societyId), eq(societyFunds.code, code)))
      .limit(1);
    if (dup) throw new AccountingError(`Fund code ${code} already exists`, "DUPLICATE_CODE", 409);
    const [row] = await tx
      .insert(societyFunds)
      .values({
        societyId: input.societyId,
        code,
        name: input.name.trim(),
        fundType: input.fundType,
        controlAccountId: input.controlAccountId,
      })
      .returning();
    return row;
  });
  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.userId,
    action: "accounting.fund.create",
    entityType: "society_funds",
    entityId: fund.id,
    metadata: { code },
  });
  return fund;
}
