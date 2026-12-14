import { accountingErrorResponse } from "@/lib/accounting/errors";
import { requireAnyPermission } from "@/lib/services/bank/route-helpers";
import { queryObject } from "@/lib/services/complaints/route-schemas";
import { createNotice, listNoticesForStaff, NOTICE_ANY } from "@/lib/services/notices/notices";
import { noticeCreateBody, noticeListQuery } from "@/lib/services/notices/route-schemas";

/** Notices (?state=draft|published|archived|all, q, page, pageSize). */
export async function GET(request: Request) {
  try {
    const staff = await requireAnyPermission(NOTICE_ANY);
    const f = noticeListQuery.parse(queryObject(request.url));
    return Response.json({ success: true, ...(await listNoticesForStaff(staff.societyId, f)) });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/notices");
  }
}

/** Writes a draft (notices.manage); publish: true publishes it at once. */
export async function POST(request: Request) {
  try {
    const staff = await requireAnyPermission(["notices.manage"]);
    const { publish, ...data } = noticeCreateBody.parse(await request.json());
    const notice = await createNotice({ societyId: staff.societyId, actor: staff, data, publish });
    return Response.json({ success: true, notice }, { status: 201 });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/notices");
  }
}
