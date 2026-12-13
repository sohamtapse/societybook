import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { requireSocietyStaff } from "@/lib/auth/context";
import { requireAnyPermission } from "@/lib/services/bank/route-helpers";
import { AUDIT_ANY, getAuditSessionDetail, updateAuditSession } from "@/lib/services/audit/audits";
import { updateSessionSchema } from "@/lib/services/audit/route-schemas";

type Ctx = { params: Promise<{ sessionId: string }> };

export async function GET(_request: Request, { params }: Ctx) {
  try {
    const staff = await requireAnyPermission(AUDIT_ANY);
    const sessionId = uuid.parse((await params).sessionId);
    return Response.json(await getAuditSessionDetail(staff.societyId, sessionId, staff));
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/audit/sessions/[id]");
  }
}

export async function PATCH(request: Request, { params }: Ctx) {
  try {
    const staff = await requireSocietyStaff(undefined, "audit.manage");
    const sessionId = uuid.parse((await params).sessionId);
    const fields = updateSessionSchema.parse(await request.json());
    const session = await updateAuditSession({ societyId: staff.societyId, actor: staff, sessionId, fields });
    return Response.json({ success: true, session });
  } catch (error) {
    return accountingErrorResponse(error, "PATCH /api/admin/audit/sessions/[id]");
  }
}
