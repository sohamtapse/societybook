import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { listRuns } from "@/lib/services/collections/billing";

export async function GET() {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.view_all");
    return Response.json({ runs: await listRuns(staff.societyId) });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/maintenance/runs");
  }
}
