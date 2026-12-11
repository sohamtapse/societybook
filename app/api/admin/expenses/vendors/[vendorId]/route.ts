import { NextRequest } from "next/server";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse, AccountingError } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { ledgerStatement } from "@/lib/services/accounting/reports";
import { todayIst } from "@/lib/services/collections/common";
import { getExpenseSystemAccounts } from "@/lib/services/expenses/common";
import { db } from "@/db";
import { getVendor, updateVendor, vendorBalances } from "@/lib/services/expenses/vendors";
import { listBills } from "@/lib/services/expenses/bills";
import { listVendorPayments } from "@/lib/services/expenses/vendor-payments";
import { query, updateVendorSchema } from "@/lib/services/expenses/route-schemas";

type Ctx = { params: Promise<{ vendorId: string }> };

/** Vendor profile, payables, bills, payments and its Sundry Creditors ledger. */
export async function GET(request: NextRequest, { params }: Ctx) {
  try {
    const staff = await requireSocietyStaff(undefined, "expenses.view");
    const vendorId = uuid.parse((await params).vendorId);
    const vendor = await getVendor(staff.societyId, vendorId);
    if (!vendor) throw new AccountingError("Vendor not found", "NOT_FOUND", 404);
    const q = query(request);
    const to = q.date("to") ?? todayIst();
    const from = q.date("from");
    const sys = await getExpenseSystemAccounts(db, staff.societyId);
    const [balances, bills, payments, ledger] = await Promise.all([
      vendorBalances(staff.societyId),
      listBills({ societyId: staff.societyId, vendorId }),
      listVendorPayments({ societyId: staff.societyId, vendorId }),
      ledgerStatement({ societyId: staff.societyId, accountId: sys.sundry_creditors, vendorId, from, to }),
    ]);
    return Response.json({ vendor, balance: balances.get(vendorId) ?? null, bills, payments, ledger });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/expenses/vendors/[vendorId]");
  }
}

export async function PATCH(request: NextRequest, { params }: Ctx) {
  try {
    const staff = await requireSocietyStaff(undefined, "expenses.create");
    const vendorId = uuid.parse((await params).vendorId);
    const data = updateVendorSchema.parse(await request.json());
    const vendor = await updateVendor({ ...data, vendorId, societyId: staff.societyId, userId: staff.id });
    return Response.json({ success: true, vendor });
  } catch (error) {
    return accountingErrorResponse(error, "PATCH /api/admin/expenses/vendors/[vendorId]");
  }
}
