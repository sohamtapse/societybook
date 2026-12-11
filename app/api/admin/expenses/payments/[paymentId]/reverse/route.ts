import { NextRequest } from "next/server";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { reverseVendorPayment } from "@/lib/services/expenses/vendor-payments";
import { reasonSchema } from "@/lib/services/expenses/route-schemas";

/** Bounced cheque / wrong entry: reverses the payment's journal and re-opens the bills it settled. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ paymentId: string }> }) {
  try {
    const staff = await requireSocietyStaff(undefined, "expenses.approve");
    const paymentId = uuid.parse((await params).paymentId);
    const { reason, date } = reasonSchema.parse(await request.json());
    const result = await reverseVendorPayment({ paymentId, reason, reversalDate: date, societyId: staff.societyId, userId: staff.id });
    return Response.json({ success: true, ...result });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/expenses/payments/[paymentId]/reverse");
  }
}
