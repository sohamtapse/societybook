import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { requireSocietyStaff } from "@/lib/auth/context";
import { requireAnyPermission } from "@/lib/services/bank/route-helpers";
import { getMeeting, updateMeeting } from "@/lib/services/meetings/meetings";
import { meetingUpdateBody } from "@/lib/services/meetings/route-schemas";

type Ctx = { params: Promise<{ meetingId: string }> };

export async function GET(_request: Request, { params }: Ctx) {
  try {
    const staff = await requireSocietyStaff();
    const meetingId = uuid.parse((await params).meetingId);
    return Response.json({ success: true, ...(await getMeeting(staff.societyId, { kind: "staff", actor: staff }, meetingId)) });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/meetings/[id]");
  }
}

/** Changes one meeting: date, time, place, people, agenda, and its minutes once held (meetings.manage). */
export async function PATCH(request: Request, { params }: Ctx) {
  try {
    const staff = await requireAnyPermission(["meetings.manage"]);
    const meetingId = uuid.parse((await params).meetingId);
    const data = meetingUpdateBody.parse(await request.json());
    const meeting = await updateMeeting({ societyId: staff.societyId, actor: staff, meetingId, data });
    return Response.json({ success: true, meeting });
  } catch (error) {
    return accountingErrorResponse(error, "PATCH /api/admin/meetings/[id]");
  }
}
