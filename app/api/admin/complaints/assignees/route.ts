import { accountingErrorResponse } from "@/lib/accounting/errors";
import { requireAnyPermission } from "@/lib/services/bank/route-helpers";
import { COMPLAINT_ANY, listAssignableStaff } from "@/lib/services/complaints/complaints";

/** Staff a complaint can be assigned to (active, with complaints.resolve or system admin). Names only. */
export async function GET() {
  try {
    const staff = await requireAnyPermission(COMPLAINT_ANY);
    return Response.json({ success: true, assignees: await listAssignableStaff(staff.societyId) });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/complaints/assignees");
  }
}
