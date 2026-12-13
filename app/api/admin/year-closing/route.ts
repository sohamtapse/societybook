import { accountingErrorResponse } from "@/lib/accounting/errors";
import { requireAnyPermission } from "@/lib/services/bank/route-helpers";
import { listYearClosings } from "@/lib/services/closing/year-closing";
import { CLOSING_VIEW } from "@/lib/services/closing/permissions";

export async function GET() {
  try {
    const staff = await requireAnyPermission(CLOSING_VIEW);
    return Response.json({ financialYears: await listYearClosings(staff.societyId) });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/year-closing");
  }
}
