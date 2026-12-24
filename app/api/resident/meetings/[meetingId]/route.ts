import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { requireResident } from "@/lib/auth/context";
import { getMeeting } from "@/lib/services/meetings/meetings";

export async function GET(_request: Request, { params }: { params: Promise<{ meetingId: string }> }) {
  try {
    const resident = await requireResident();
    const meetingId = uuid.parse((await params).meetingId);
    return Response.json({ success: true, ...(await getMeeting(resident.societyId, { kind: "resident", accountId: resident.id }, meetingId)) });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/resident/meetings/[id]");
  }
}
