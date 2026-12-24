import { accountingErrorResponse } from "@/lib/accounting/errors";
import { getVerifiedTokenPayload, requireSocietyStaff } from "@/lib/auth/context";
import { getReminders, loginKeyOf } from "@/lib/services/meetings/meetings";

/** The signed-in person's meeting reminders (any staff member; society admins always get them). */
export async function GET() {
  try {
    const staff = await requireSocietyStaff();
    const loginKey = loginKeyOf((await getVerifiedTokenPayload())?.sid);
    return Response.json({ success: true, loginKey, ...(await getReminders(staff.societyId, { kind: "staff", actor: staff })) });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/meetings/reminders");
  }
}
