import { NextRequest } from "next/server";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { cancelBill } from "@/lib/services/expenses/bills";
import { reasonSchema } from "@/lib/services/expenses/route-schemas";

/** Cancels a posted bill by reversing its journal entry. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ billId: string }> }) {
  try {
    const staff = await requireSocietyStaff(undefined, "expenses.approve");
    const billId = uuid.parse((await params).billId);
    const { reason, date } = reasonSchema.parse(await request.json());
    const result = await cancelBill({ billId, reason, cancellationDate: date, societyId: staff.societyId, userId: staff.id });
    return Response.json({ success: true, ...result });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/expenses/bills/[billId]/cancel");
  }
}
