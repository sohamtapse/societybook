import { NextRequest } from "next/server";
import { z } from "zod";
import { requireResident } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { moneyInput } from "@/lib/accounting/route-schemas";
import { logSocietyAction } from "@/lib/audit";
import { createResidentOrder } from "@/lib/services/collections/razorpay";

const schema = z.object({ amount: moneyInput, idempotencyKey: z.string().max(128).nullish() });

/** Creates a Razorpay order with THIS society's own keys. Returns what Razorpay Checkout needs. */
export async function POST(request: NextRequest) {
  try {
    const resident = await requireResident();
    const data = schema.parse(await request.json());
    const checkout = await createResidentOrder({
      societyId: resident.societyId,
      flatId: resident.flatId,
      portalAccountId: resident.id,
      amount: data.amount,
      idempotencyKey: request.headers.get("idempotency-key") ?? data.idempotencyKey ?? null,
    });
    await logSocietyAction({ societyId: resident.societyId, actorType: "resident", actorId: resident.id, action: "payment.online_checkout_started", entityType: "payment", entityId: checkout.paymentId, metadata: { amount: checkout.amount, orderId: checkout.orderId } });
    return Response.json({ success: true, checkout }, { status: 201 });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/resident/payments/razorpay/order");
  }
}
