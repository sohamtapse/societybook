import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { isoDate, uuid } from "@/lib/accounting/route-schemas";
import { logSocietyAction } from "@/lib/audit";
import { applyAdvances } from "@/lib/services/collections/payments";

const schema = z.object({ date: isoDate.optional(), flatIds: z.array(uuid).max(5000).optional() });

/** Applies flats' advance (credit) balances to their unpaid bills, oldest first. */
export async function POST(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.generate");
    const data = schema.parse(await request.json().catch(() => ({})));
    const result = await applyAdvances({ societyId: staff.societyId, userId: staff.id, ...data });
    if (result.entries > 0) {
      await logSocietyAction({ societyId: staff.societyId, actorType: "staff", actorId: staff.id, action: "maintenance.advances_applied", entityType: "payment", metadata: result });
    }
    return Response.json({ success: true, ...result });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/maintenance/apply-advances");
  }
}
