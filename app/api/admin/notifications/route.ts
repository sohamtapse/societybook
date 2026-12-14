import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { queryObject } from "@/lib/services/complaints/route-schemas";
import { listNotifications } from "@/lib/services/notifications/notifications";
import { notificationListQuery } from "@/lib/services/notifications/route-schemas";

/** Your own notifications in this society (?unread=true, limit, before=<createdAt cursor>). */
export async function GET(request: Request) {
  try {
    const staff = await requireSocietyStaff();
    const r = { kind: "staff" as const, societyId: staff.societyId, userId: staff.id };
    const q = notificationListQuery.parse(queryObject(request.url));
    return Response.json({ success: true, ...(await listNotifications(r, { unreadOnly: q.unread, limit: q.limit, before: q.before })) });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/notifications");
  }
}
