import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { isoDate, uuid } from "@/lib/accounting/route-schemas";
import { logSocietyAction } from "@/lib/audit";
import { reversePayment } from "@/lib/services/collections/payments";

const schema = z.object({ reason: z.string().trim().min(3).max(1000), reversalDate: isoDate.optional() });

/** Bounced cheque / wrong entry: mirrors every journal of the payment and cancels its receipt. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ paymentId: string }> }) {
  try {
    const staff = await requireSocietyStaff(undefined, "accounting.approve_entry");
    const paymentId = uuid.parse((await params).paymentId);
    const data = schema.parse(await request.json());
    const result = await reversePayment({ societyId: staff.societyId, userId: staff.id, paymentId, ...data });
    await logSocietyAction({ societyId: staff.societyId, actorType: "staff", actorId: staff.id, action: "payment.reversed", entityType: "payment", entityId: paymentId, metadata: { reason: data.reason, reversalEntries: result.reversalEntryIds } });
    return Response.json({ success: true, ...result });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/payments/[paymentId]/reverse");
  }
}
