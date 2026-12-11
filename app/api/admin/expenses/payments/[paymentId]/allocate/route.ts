import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { allocateVendorPayment } from "@/lib/services/expenses/vendor-payments";
import { allocationsSchema } from "@/lib/services/expenses/route-schemas";

const schema = z.object({ allocations: allocationsSchema.optional() });

/** Applies a payment's unapplied money (vendor advance) to open bills. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ paymentId: string }> }) {
  try {
    const staff = await requireSocietyStaff(undefined, "expenses.pay");
    const paymentId = uuid.parse((await params).paymentId);
    const data = schema.parse(await request.json().catch(() => ({})));
    const detail = await allocateVendorPayment({ paymentId, allocations: data.allocations, societyId: staff.societyId, userId: staff.id });
    return Response.json({ success: true, ...detail });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/expenses/payments/[paymentId]/allocate");
  }
}
