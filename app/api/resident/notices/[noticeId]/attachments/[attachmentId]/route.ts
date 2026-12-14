import { requireResident } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { serveNoticeAttachmentForFlat } from "@/lib/services/notices/notices";

/** A file of a notice the signed-in flat can see. */
export async function GET(_request: Request, { params }: { params: Promise<{ noticeId: string; attachmentId: string }> }) {
  try {
    const resident = await requireResident();
    const p = await params;
    return await serveNoticeAttachmentForFlat(resident.societyId, resident.flatId, uuid.parse(p.noticeId), uuid.parse(p.attachmentId));
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/resident/notices/[id]/attachments/[id]");
  }
}
