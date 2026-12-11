import { NextRequest } from "next/server";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { submitBill } from "@/lib/services/expenses/bills";

export async function POST(_request: NextRequest, { params }: { params: Promise<{ billId: string }> }) {
  try {
    const staff = await requireSocietyStaff(undefined, "expenses.create");
    const billId = uuid.parse((await params).billId);
    const bill = await submitBill({ billId, societyId: staff.societyId, userId: staff.id });
    return Response.json({ success: true, bill });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/expenses/bills/[billId]/submit");
  }
}
