import { NextRequest } from "next/server";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { rejectBill } from "@/lib/services/expenses/bills";
import { reasonSchema } from "@/lib/services/expenses/route-schemas";

export async function POST(request: NextRequest, { params }: { params: Promise<{ billId: string }> }) {
  try {
    const staff = await requireSocietyStaff(undefined, "expenses.approve");
    const billId = uuid.parse((await params).billId);
    const { reason } = reasonSchema.parse(await request.json());
    const bill = await rejectBill({ billId, reason, societyId: staff.societyId, userId: staff.id });
    return Response.json({ success: true, bill });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/expenses/bills/[billId]/reject");
  }
}
