import { requireResident } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { markNotificationsRead } from "@/lib/services/notifications/notifications";
import { markReadBody } from "@/lib/services/notifications/route-schemas";

/** Marks your notifications read: { ids: [...] } or { all: true }. Ids that are not yours are ignored. */
export async function POST(request: Request) {
  try {
    const resident = await requireResident();
    const r = { kind: "resident" as const, societyId: resident.societyId, accountId: resident.id };
    const body = markReadBody.parse(await request.json());
    const updated = await markNotificationsRead(r, "all" in body ? "all" : body.ids);
    return Response.json({ success: true, updated });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/resident/notifications/read");
  }
}
