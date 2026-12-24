import { accountingErrorResponse } from "@/lib/accounting/errors";
import { getVerifiedTokenPayload, requireResident } from "@/lib/auth/context";
import { getReminders, loginKeyOf } from "@/lib/services/meetings/meetings";

/** Meeting reminders of the signed-in flat (only meetings that residents are invited to). */
export async function GET() {
  try {
    const resident = await requireResident();
    const loginKey = loginKeyOf((await getVerifiedTokenPayload())?.sid);
    return Response.json({ success: true, loginKey, ...(await getReminders(resident.societyId, { kind: "resident", accountId: resident.id })) });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/resident/meetings/reminders");
  }
}
