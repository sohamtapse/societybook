import { NextRequest } from "next/server";
import { z } from "zod";
import { requireResident } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { verifyResidentCheckout } from "@/lib/services/collections/razorpay";

const schema = z.object({
  razorpay_order_id: z.string().min(5).max(64),
  razorpay_payment_id: z.string().min(5).max(64),
  razorpay_signature: z.string().min(16).max(256),
});

/** Razorpay Checkout success handler. Signature + server-side fetch; the webhook is the backup path. */
export async function POST(request: NextRequest) {
  try {
    const resident = await requireResident();
    const data = schema.parse(await request.json());
    const result = await verifyResidentCheckout({
      societyId: resident.societyId,
      flatId: resident.flatId,
      orderId: data.razorpay_order_id,
      gatewayPaymentId: data.razorpay_payment_id,
      signature: data.razorpay_signature,
    });
    return Response.json({ success: true, ...result });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/resident/payments/razorpay/verify");
  }
}
