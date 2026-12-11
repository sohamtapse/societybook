import { NextRequest } from "next/server";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { payablesAging } from "@/lib/services/expenses/reports";
import { query } from "@/lib/services/expenses/route-schemas";

/** Open vendor bills by age bucket (payables schedule). */
export async function GET(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "expenses.view");
    return Response.json(await payablesAging({ societyId: staff.societyId, asOf: query(request).date("asOf") }));
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/expenses/aging");
  }
}
