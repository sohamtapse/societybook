import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { requireAnyPermission } from "@/lib/services/bank/route-helpers";
import { changeMeetingStatus } from "@/lib/services/meetings/meetings";
import { meetingStatusBody } from "@/lib/services/meetings/route-schemas";

/** action: held | cancel | reopen (meetings.manage). */
export async function POST(request: Request, { params }: { params: Promise<{ meetingId: string }> }) {
  try {
    const staff = await requireAnyPermission(["meetings.manage"]);
    const meetingId = uuid.parse((await params).meetingId);
    const body = meetingStatusBody.parse(await request.json());
    const meeting = await changeMeetingStatus({ societyId: staff.societyId, actor: staff, meetingId, ...body });
    return Response.json({ success: true, meeting });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/meetings/[id]/status");
  }
}
