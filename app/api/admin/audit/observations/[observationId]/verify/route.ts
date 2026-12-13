import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { requireSocietyStaff } from "@/lib/auth/context";
import { verifyObservation } from "@/lib/services/audit/audits";
import { verifySchema } from "@/lib/services/audit/route-schemas";

export async function POST(request: Request, { params }: { params: Promise<{ observationId: string }> }) {
  try {
    const staff = await requireSocietyStaff(undefined, "audit.observe");
    const observationId = uuid.parse((await params).observationId);
    const { decision, remarks } = verifySchema.parse(await request.json());
    const observation = await verifyObservation({ societyId: staff.societyId, actor: staff, observationId, decision, remarks });
    return Response.json({ success: true, observation });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/audit/observations/[id]/verify");
  }
}
