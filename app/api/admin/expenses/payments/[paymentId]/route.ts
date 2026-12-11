import { NextRequest } from "next/server";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse, AccountingError } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { getVendorPaymentDetail } from "@/lib/services/expenses/vendor-payments";

export async function GET(_request: NextRequest, { params }: { params: Promise<{ paymentId: string }> }) {
  try {
    const staff = await requireSocietyStaff(undefined, "expenses.view");
    const paymentId = uuid.parse((await params).paymentId);
    const detail = await getVendorPaymentDetail(staff.societyId, paymentId);
    if (!detail) throw new AccountingError("Vendor payment not found", "NOT_FOUND", 404);
    return Response.json(detail);
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/expenses/payments/[paymentId]");
  }
}
