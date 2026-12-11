import { NextRequest } from "next/server";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { reverseFundTransaction } from "@/lib/services/expenses/funds";
import { reasonSchema } from "@/lib/services/expenses/route-schemas";

export async function POST(request: NextRequest, { params }: { params: Promise<{ transactionId: string }> }) {
  try {
    const staff = await requireSocietyStaff(undefined, "funds.manage");
    const transactionId = uuid.parse((await params).transactionId);
    const { reason, date } = reasonSchema.parse(await request.json());
    const result = await reverseFundTransaction({ transactionId, reason, reversalDate: date, societyId: staff.societyId, userId: staff.id });
    return Response.json({ success: true, ...result });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/funds/transactions/[transactionId]/reverse");
  }
}
