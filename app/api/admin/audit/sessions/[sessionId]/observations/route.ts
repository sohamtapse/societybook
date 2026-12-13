import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { requireSocietyStaff } from "@/lib/auth/context";
import { createObservation } from "@/lib/services/audit/audits";
import { observationSchema } from "@/lib/services/audit/route-schemas";

/** The auditor raises an observation (only the assigned auditor, when one is named). */
export async function POST(request: Request, { params }: { params: Promise<{ sessionId: string }> }) {
  try {
    const staff = await requireSocietyStaff(undefined, "audit.observe");
    const sessionId = uuid.parse((await params).sessionId);
    const body = observationSchema.parse(await request.json());
    const observation = await createObservation({ ...body, societyId: staff.societyId, actor: staff, sessionId });
    return Response.json({ success: true, observation }, { status: 201 });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/audit/sessions/[id]/observations");
  }
}
