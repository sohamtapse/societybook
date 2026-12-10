import { NextRequest } from "next/server";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { logSocietyAction } from "@/lib/audit";
import { syncPaymentWithGateway } from "@/lib/services/collections/razorpay";

/** Asks Razorpay for the order's status and confirms the payment if it was captured. */
export async function POST(_request: NextRequest, { params }: { params: Promise<{ paymentId: string }> }) {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.collect");
    const paymentId = uuid.parse((await params).paymentId);
    const result = await syncPaymentWithGateway(staff.societyId, paymentId);
    await logSocietyAction({ societyId: staff.societyId, actorType: "staff", actorId: staff.id, action: "payment.gateway_synced", entityType: "payment", entityId: paymentId, metadata: result });
    return Response.json({ success: true, ...result });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/payments/[paymentId]/sync");
  }
}
