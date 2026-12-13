import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { requireAnyPermission } from "@/lib/services/bank/route-helpers";
import { AUDIT_ANY, changeSessionStatus } from "@/lib/services/audit/audits";
import { sessionStatusSchema } from "@/lib/services/audit/route-schemas";

/** submit (the auditor) · close / reopen (audit.manage): checked by the service. */
export async function POST(request: Request, { params }: { params: Promise<{ sessionId: string }> }) {
  try {
    const staff = await requireAnyPermission(AUDIT_ANY);
    const sessionId = uuid.parse((await params).sessionId);
    const { action, reason } = sessionStatusSchema.parse(await request.json());
    const session = await changeSessionStatus({ societyId: staff.societyId, actor: staff, sessionId, action, reason });
    return Response.json({ success: true, session });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/audit/sessions/[id]/status");
  }
}
