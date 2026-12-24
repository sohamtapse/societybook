import { accountingErrorResponse } from "@/lib/accounting/errors";
import { requireSocietyStaff } from "@/lib/auth/context";
import { requireAnyPermission } from "@/lib/services/bank/route-helpers";
import { queryObject } from "@/lib/services/complaints/route-schemas";
import { canManageMeetings, canViewAllMeetings, createMeeting, listMeetings, listPlans } from "@/lib/services/meetings/meetings";
import { meetingCreateBody, meetingListQuery } from "@/lib/services/meetings/route-schemas";

/**
 * Meetings (?scope=upcoming|past, page, pageSize). With meetings.view or meetings.manage: all of the
 * society's, and its repeating schedules. Other staff: only the meetings they are invited to.
 */
export async function GET(request: Request) {
  try {
    const staff = await requireSocietyStaff();
    const f = meetingListQuery.parse(queryObject(request.url));
    const you = { canManage: canManageMeetings(staff), canViewAll: canViewAllMeetings(staff) };
    const list = await listMeetings(staff.societyId, { kind: "staff", actor: staff }, f);
    const plans = you.canViewAll && f.scope !== "past" ? await listPlans(staff.societyId) : [];
    return Response.json({ success: true, ...list, plans, you });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/meetings");
  }
}

/** Schedules a meeting; `repeat` makes it a repeating one (meetings.manage). */
export async function POST(request: Request) {
  try {
    const staff = await requireAnyPermission(["meetings.manage"]);
    const data = meetingCreateBody.parse(await request.json());
    const meeting = await createMeeting({ societyId: staff.societyId, actor: staff, data });
    return Response.json({ success: true, meeting }, { status: 201 });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/meetings");
  }
}
