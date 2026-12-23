import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { isoDate, moneyInput, uuid } from "@/lib/accounting/route-schemas";
import { logSocietyAction } from "@/lib/audit";
import { listPayments, recordStaffPayment } from "@/lib/services/collections/payments";

const allocationSchema = z
  .array(z.object({ demandId: uuid.nullable(), amount: moneyInput }))
  .max(100)
  .optional();

const recordSchema = z.object({
  flatId: uuid,
  amount: moneyInput,
  paymentDate: isoDate,
  mode: z.enum(["upi", "bank_transfer", "cash", "cheque"]),
  utrReference: z.string().max(64).nullish(),
  chequeNumber: z.string().max(32).nullish(),
  remarks: z.string().max(1000).nullish(),
  depositAccountId: uuid.nullish(),
  approveNow: z.boolean().optional(),
  postingDate: isoDate.optional(),
  allocations: allocationSchema,
});

const listSchema = z.object({
  status: z.enum(["initiated", "pending_verification", "approved", "rejected", "failed", "reversed"]).optional(),
  flatId: uuid.optional(),
  mode: z.enum(["razorpay", "upi", "bank_transfer", "cash", "cheque"]).optional(),
});

export async function GET(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.view_all");
    const q = listSchema.parse(Object.fromEntries(request.nextUrl.searchParams));
    return Response.json({ payments: await listPayments({ societyId: staff.societyId, ...q }) });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/payments");
  }
}

/** Staff records a payment received (cash / cheque / transfer / UPI). Approved immediately unless approveNow=false. */
export async function POST(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.collect");
    const body = await request.json();
    const data = recordSchema.parse(body);
    const idempotencyKey = request.headers.get("idempotency-key") ?? (typeof body?.idempotencyKey === "string" ? body.idempotencyKey : null);
    const result = await recordStaffPayment({ ...data, societyId: staff.societyId, userId: staff.id, idempotencyKey });
    if (!result.replay) {
      await logSocietyAction({ societyId: staff.societyId, actorType: "staff", actorId: staff.id, action: result.confirmation ? "payment.recorded_and_approved" : "payment.recorded", entityType: "payment", entityId: result.payment.id, metadata: { amount: result.payment.amount, mode: data.mode, receipt: result.confirmation?.receipt.receiptNumber } });
    }
    return Response.json(
      {
        success: true,
        replay: result.replay,
        payment: result.payment,
        receipt: result.confirmation?.receipt ?? null,
        voucherNumber: result.confirmation?.voucherNumber ?? null,
        allocated: result.confirmation?.allocated ?? null,
        advance: result.confirmation?.advance ?? null,
        yearDiscount: result.confirmation?.yearDiscount ?? null,
      },
      { status: result.replay ? 200 : 201 }
    );
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/payments");
  }
}
