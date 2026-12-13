import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { requireSocietyStaff } from "@/lib/auth/context";
import { requireAnyPermission } from "@/lib/services/bank/route-helpers";
import { AUDIT_ANY, observationHistory, updateObservation } from "@/lib/services/audit/audits";
import { observationUpdateSchema } from "@/lib/services/audit/route-schemas";

type Ctx = { params: Promise<{ observationId: string }> };

/** The observation with its full history. */
export async function GET(_request: Request, { params }: Ctx) {
  try {
    const staff = await requireAnyPermission(AUDIT_ANY);
    const observationId = uuid.parse((await params).observationId);
    return Response.json(await observationHistory(staff.societyId, observationId));
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/audit/observations/[id]");
  }
}

export async function PATCH(request: Request, { params }: Ctx) {
  try {
    const staff = await requireSocietyStaff(undefined, "audit.observe");
    const observationId = uuid.parse((await params).observationId);
    const fields = observationUpdateSchema.parse(await request.json());
    const observation = await updateObservation({ societyId: staff.societyId, actor: staff, observationId, fields });
    return Response.json({ success: true, observation });
  } catch (error) {
    return accountingErrorResponse(error, "PATCH /api/admin/audit/observations/[id]");
  }
}
