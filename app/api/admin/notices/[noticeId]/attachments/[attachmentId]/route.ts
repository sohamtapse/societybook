import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { requireAnyPermission } from "@/lib/services/bank/route-helpers";
import { NOTICE_ANY, removeNoticeAttachment, serveNoticeAttachmentForStaff } from "@/lib/services/notices/notices";

type Ctx = { params: Promise<{ noticeId: string; attachmentId: string }> };

export async function GET(_request: Request, { params }: Ctx) {
  try {
    const staff = await requireAnyPermission(NOTICE_ANY);
    const p = await params;
    return await serveNoticeAttachmentForStaff(staff.societyId, uuid.parse(p.noticeId), uuid.parse(p.attachmentId));
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/notices/[id]/attachments/[id]");
  }
}

export async function DELETE(_request: Request, { params }: Ctx) {
  try {
    const staff = await requireAnyPermission(["notices.manage"]);
    const p = await params;
    await removeNoticeAttachment({ societyId: staff.societyId, actor: staff, noticeId: uuid.parse(p.noticeId), attachmentId: uuid.parse(p.attachmentId) });
    return Response.json({ success: true });
  } catch (error) {
    return accountingErrorResponse(error, "DELETE /api/admin/notices/[id]/attachments/[id]");
  }
}
