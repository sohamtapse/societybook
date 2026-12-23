import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { isoDate, moneyInput, uuid } from "@/lib/accounting/route-schemas";
import { logSocietyAction } from "@/lib/audit";
import { verifyPayment } from "@/lib/services/collections/payments";
import { notifyFlats } from "@/lib/services/notifications/notifications";

const allocationSchema = z
  .array(z.object({ demandId: uuid.nullable(), amount: moneyInput }))
  .max(100)
  .optional();

const schema = z.object({
  decision: z.enum(["approve", "reject"]),
  notes: z.string().max(1000).nullish(),
  postingDate: isoDate.optional(),
  depositAccountId: uuid.nullish(),
  allocations: allocationSchema,
});

/** Approve (=> allocation + receipt + journal, atomically) or reject a pending UTR submission. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ paymentId: string }> }) {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.collect");
    const paymentId = uuid.parse((await params).paymentId);
    const data = schema.parse(await request.json());
    const result = await verifyPayment({ ...data, societyId: staff.societyId, userId: staff.id, paymentId });
    await logSocietyAction({ societyId: staff.societyId, actorType: "staff", actorId: staff.id, action: data.decision === "approve" ? "payment.approved" : "payment.rejected", entityType: "payment", entityId: paymentId, metadata: { notes: data.notes ?? null, receipt: result.confirmation?.receipt.receiptNumber ?? null, amount: result.payment.amount } });
    // After commit: tell the flat (in-app only; never fails the request).
    const approved = data.decision === "approve";
    await notifyFlats(staff.societyId, [result.payment.flatId], {
      type: approved ? "payment.approved" : "payment.rejected",
      title: approved
        ? `Payment of ₹${result.payment.amount} confirmed${result.confirmation ? ` — receipt ${result.confirmation.receipt.receiptNumber}` : ""}`
        : `Payment of ₹${result.payment.amount} was not accepted`,
      body: approved ? null : data.notes?.trim() || "Please contact the society office.",
      entityType: "payment",
      entityId: paymentId,
    });
    return Response.json({
      success: true,
      payment: result.payment,
      receipt: result.confirmation?.receipt ?? null,
      voucherNumber: result.confirmation?.voucherNumber ?? null,
      allocated: result.confirmation?.allocated ?? null,
      advance: result.confirmation?.advance ?? null,
      yearDiscount: result.confirmation?.yearDiscount ?? null,
    });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/payments/[paymentId]/verify");
  }
}
