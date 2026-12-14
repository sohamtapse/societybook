import { requireResident } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { queryObject } from "@/lib/services/complaints/route-schemas";
import { listNoticesForFlat } from "@/lib/services/notices/notices";
import { residentNoticeQuery } from "@/lib/services/notices/route-schemas";

/** Notices for the signed-in flat: pinned first, then newest. */
export async function GET(request: Request) {
  try {
    const resident = await requireResident();
    const f = residentNoticeQuery.parse(queryObject(request.url));
    return Response.json({ success: true, ...(await listNoticesForFlat(resident.societyId, resident.flatId, f)) });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/resident/notices");
  }
}
