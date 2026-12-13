import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { requireSocietyStaff } from "@/lib/auth/context";
import { requireAnyPermission } from "@/lib/services/bank/route-helpers";
import { AUDIT_ANY, createAuditSession, listAuditSessions } from "@/lib/services/audit/audits";
import { createSessionSchema } from "@/lib/services/audit/route-schemas";

export async function GET(request: Request) {
  try {
    const staff = await requireAnyPermission(AUDIT_ANY);
    const fy = new URL(request.url).searchParams.get("financialYearId");
    const sessions = await listAuditSessions(staff.societyId, { financialYearId: fy ? uuid.parse(fy) : undefined });
    return Response.json({ sessions });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/audit/sessions");
  }
}

export async function POST(request: Request) {
  try {
    const staff = await requireSocietyStaff(undefined, "audit.manage");
    const body = createSessionSchema.parse(await request.json());
    const session = await createAuditSession({ ...body, societyId: staff.societyId, actor: staff });
    return Response.json({ success: true, session }, { status: 201 });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/audit/sessions");
  }
}
