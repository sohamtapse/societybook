import { NextRequest } from "next/server";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { expensesOverview } from "@/lib/services/expenses/reports";
import { query } from "@/lib/services/expenses/route-schemas";

/** Bills by status, payables, vendor advances, overdue amount and expense by category for a period. */
export async function GET(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "expenses.view");
    const q = query(request);
    return Response.json(await expensesOverview({ societyId: staff.societyId, from: q.date("from"), to: q.date("to") }));
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/expenses/summary");
  }
}
