import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { requireAnyPermission } from "@/lib/services/bank/route-helpers";
import { publishNotice } from "@/lib/services/notices/notices";

export async function POST(_request: Request, { params }: { params: Promise<{ noticeId: string }> }) {
  try {
    const staff = await requireAnyPermission(["notices.manage"]);
    const noticeId = uuid.parse((await params).noticeId);
    const result = await publishNotice({ societyId: staff.societyId, actor: staff, noticeId });
    return Response.json({ success: true, ...result });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/notices/[id]/publish");
  }
}
