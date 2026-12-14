import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { requireAnyPermission } from "@/lib/services/bank/route-helpers";
import { deleteDraftNotice, getNoticeForStaff, NOTICE_ANY, updateNotice } from "@/lib/services/notices/notices";
import { noticeUpdateBody } from "@/lib/services/notices/route-schemas";

type Ctx = { params: Promise<{ noticeId: string }> };

export async function GET(_request: Request, { params }: Ctx) {
  try {
    const staff = await requireAnyPermission(NOTICE_ANY);
    const noticeId = uuid.parse((await params).noticeId);
    return Response.json({ success: true, ...(await getNoticeForStaff(staff.societyId, noticeId, staff)) });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/notices/[id]");
  }
}

/** Edits a draft or a published notice (audience is fixed once published). */
export async function PATCH(request: Request, { params }: Ctx) {
  try {
    const staff = await requireAnyPermission(["notices.manage"]);
    const noticeId = uuid.parse((await params).noticeId);
    const data = noticeUpdateBody.parse(await request.json());
    const notice = await updateNotice({ societyId: staff.societyId, actor: staff, noticeId, data });
    return Response.json({ success: true, notice });
  } catch (error) {
    return accountingErrorResponse(error, "PATCH /api/admin/notices/[id]");
  }
}

/** Deletes a draft that was never published. */
export async function DELETE(_request: Request, { params }: Ctx) {
  try {
    const staff = await requireAnyPermission(["notices.manage"]);
    const noticeId = uuid.parse((await params).noticeId);
    await deleteDraftNotice({ societyId: staff.societyId, actor: staff, noticeId });
    return Response.json({ success: true });
  } catch (error) {
    return accountingErrorResponse(error, "DELETE /api/admin/notices/[id]");
  }
}
