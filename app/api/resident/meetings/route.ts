import { accountingErrorResponse } from "@/lib/accounting/errors";
import { requireResident } from "@/lib/auth/context";
import { queryObject } from "@/lib/services/complaints/route-schemas";
import { listMeetings } from "@/lib/services/meetings/meetings";
import { meetingListQuery } from "@/lib/services/meetings/route-schemas";

/** Meetings that residents are invited to (?scope=upcoming|past, page, pageSize). */
export async function GET(request: Request) {
  try {
    const resident = await requireResident();
    const f = meetingListQuery.parse(queryObject(request.url));
    return Response.json({ success: true, ...(await listMeetings(resident.societyId, { kind: "resident", accountId: resident.id }, f)) });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/resident/meetings");
  }
}
