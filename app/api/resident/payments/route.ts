import { NextRequest } from "next/server";
import { z } from "zod";
import { requireResident } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { isoDate, moneyInput, uuid } from "@/lib/accounting/route-schemas";
import { logSocietyAction } from "@/lib/audit";
import { listPayments, newPaymentId, submitResidentPayment } from "@/lib/services/collections/payments";

const schema = z.object({
  amount: moneyInput,
  paymentDate: isoDate,
  mode: z.enum(["upi", "bank_transfer"]),
  paymentMethodId: uuid.nullish(),
  utrReference: z.string().trim().min(1).max(64),
  remarks: z.string().max(1000).nullish(),
  idempotencyKey: z.string().max(128).nullish(),
});

export async function GET() {
  try {
    const resident = await requireResident();
    const rows = await listPayments({ societyId: resident.societyId, flatId: resident.flatId, limit: 100 });
    return Response.json({ payments: rows.filter((p) => p.status !== "initiated") });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/resident/payments");
  }
}

/**
 * Resident tells the society "I paid by UPI / bank transfer, here is the UTR".
 * This NEVER marks anything paid: it creates a pending_verification payment for staff to approve
 * after matching the UTR with the bank statement. No file upload: the UTR is the evidence.
 */
export async function POST(request: NextRequest) {
  try {
    const resident = await requireResident();
    if (!(request.headers.get("content-type") ?? "").includes("application/json")) {
      return Response.json({ error: "Send the payment details as JSON" }, { status: 415 });
    }
    const data = schema.parse(await request.json());
    const id = newPaymentId();
    const { payment, replay } = await submitResidentPayment({
      ...data,
      idempotencyKey: request.headers.get("idempotency-key") ?? data.idempotencyKey ?? null,
      societyId: resident.societyId,
      flatId: resident.flatId,
      portalAccountId: resident.id,
      paymentId: id,
    });
    if (!replay) {
      await logSocietyAction({ societyId: resident.societyId, actorType: "resident", actorId: resident.id, action: "payment.reference_submitted", entityType: "payment", entityId: payment.id, metadata: { amount: payment.amount, mode: payment.paymentMode, utr: payment.utrReference } });
    }
    return Response.json(
      { success: true, replay, payment: { id: payment.id, status: payment.status, amount: payment.amount, utrReference: payment.utrReference } },
      { status: replay ? 200 : 201 }
    );
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/resident/payments");
  }
}
