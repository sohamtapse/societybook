import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { requireSocietyStaff } from "@/lib/auth/context";
import { respondToObservation } from "@/lib/services/audit/audits";
import { respondSchema } from "@/lib/services/audit/route-schemas";

export async function POST(request: Request, { params }: { params: Promise<{ observationId: string }> }) {
  try {
    const staff = await requireSocietyStaff(undefined, "audit.rectify");
    const observationId = uuid.parse((await params).observationId);
    const { response } = respondSchema.parse(await request.json());
    const observation = await respondToObservation({ societyId: staff.societyId, actor: staff, observationId, response });
    return Response.json({ success: true, observation });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/audit/observations/[id]/respond");
  }
}
