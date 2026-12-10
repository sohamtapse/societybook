import { NextRequest } from "next/server";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { getPaymentDetail } from "@/lib/services/collections/payments";

export async function GET(_request: NextRequest, { params }: { params: Promise<{ paymentId: string }> }) {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.view_all");
    const paymentId = uuid.parse((await params).paymentId);
    return Response.json(await getPaymentDetail(staff.societyId, paymentId));
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/payments/[paymentId]");
  }
}
