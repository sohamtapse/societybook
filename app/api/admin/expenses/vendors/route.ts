import { NextRequest } from "next/server";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { createVendor, listVendorsWithBalances } from "@/lib/services/expenses/vendors";
import { createVendorSchema } from "@/lib/services/expenses/route-schemas";

/** Vendors with payables: ledger balance, open bills, overdue and unapplied payments. */
export async function GET(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "expenses.view");
    const includeInactive = new URL(request.url).searchParams.get("includeInactive") === "1";
    return Response.json({ vendors: await listVendorsWithBalances(staff.societyId, { includeInactive }) });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/expenses/vendors");
  }
}

export async function POST(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "expenses.create");
    const data = createVendorSchema.parse(await request.json());
    const vendor = await createVendor({ ...data, societyId: staff.societyId, userId: staff.id });
    return Response.json({ success: true, vendor }, { status: 201 });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/expenses/vendors");
  }
}
