import { AccountingError, accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { requireAnyPermission } from "@/lib/services/bank/route-helpers";
import { addNoticeAttachment } from "@/lib/services/notices/notices";

/** Attaches a PDF or photo to a notice (multipart field "file"; notices.manage; at most 5). */
export async function POST(request: Request, { params }: { params: Promise<{ noticeId: string }> }) {
  try {
    const staff = await requireAnyPermission(["notices.manage"]);
    const noticeId = uuid.parse((await params).noticeId);
    const form = await request.formData().catch(() => {
      throw new AccountingError("Send the file as multipart/form-data", "INVALID_FILE", 400);
    });
    const file = form.get("file");
    if (!(file instanceof File)) throw new AccountingError("file is required", "INVALID_FILE", 400);
    const attachment = await addNoticeAttachment({ societyId: staff.societyId, actor: staff, noticeId, file });
    return Response.json({ success: true, attachment }, { status: 201 });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/notices/[id]/attachments");
  }
}
