import { NextRequest } from "next/server";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { listVendorPayments, recordVendorPayment } from "@/lib/services/expenses/vendor-payments";
import { query, vendorPaymentSchema } from "@/lib/services/expenses/route-schemas";

export async function GET(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "expenses.view");
    const q = query(request);
    const payments = await listVendorPayments({
      societyId: staff.societyId,
      vendorId: q.id("vendorId"),
      status: q.oneOf("status", ["posted", "reversed"] as const),
      from: q.date("from"),
      to: q.date("to"),
      limit: q.int("limit"),
    });
    return Response.json({ payments });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/expenses/payments");
  }
}

/** Pays a vendor: posts Dr Sundry Creditors / Cr Cash/Bank and settles bills (oldest first unless split given). */
export async function POST(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "expenses.pay");
    const data = vendorPaymentSchema.parse(await request.json());
    const result = await recordVendorPayment({ ...data, societyId: staff.societyId, userId: staff.id });
    return Response.json({ success: true, ...result }, { status: result.replay ? 200 : 201 });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/expenses/payments");
  }
}
