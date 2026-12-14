import { requireResident } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { getNoticeForFlat } from "@/lib/services/notices/notices";

export async function GET(_request: Request, { params }: { params: Promise<{ noticeId: string }> }) {
  try {
    const resident = await requireResident();
    const noticeId = uuid.parse((await params).noticeId);
    return Response.json({ success: true, ...(await getNoticeForFlat(resident.societyId, resident.flatId, noticeId)) });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/resident/notices/[id]");
  }
}
