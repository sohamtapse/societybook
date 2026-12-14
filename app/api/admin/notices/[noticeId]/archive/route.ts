import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { requireAnyPermission } from "@/lib/services/bank/route-helpers";
import { archiveNotice } from "@/lib/services/notices/notices";

export async function POST(_request: Request, { params }: { params: Promise<{ noticeId: string }> }) {
  try {
    const staff = await requireAnyPermission(["notices.manage"]);
    const noticeId = uuid.parse((await params).noticeId);
    const result = await archiveNotice({ societyId: staff.societyId, actor: staff, noticeId });
    return Response.json({ success: true, notice: result });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/notices/[id]/archive");
  }
}
