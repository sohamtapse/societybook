import { accountingErrorResponse } from "@/lib/accounting/errors";
import { requireAnyPermission } from "@/lib/services/bank/route-helpers";
import { listMeetingStaff } from "@/lib/services/meetings/meetings";

/** Staff that can be chosen for a meeting: names and roles only (meetings.manage). */
export async function GET() {
  try {
    const staff = await requireAnyPermission(["meetings.manage"]);
    return Response.json({ success: true, staff: await listMeetingStaff(staff.societyId, staff) });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/meetings/staff");
  }
}
