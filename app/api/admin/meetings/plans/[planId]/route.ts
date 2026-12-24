import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { requireAnyPermission } from "@/lib/services/bank/route-helpers";
import { updatePlan } from "@/lib/services/meetings/meetings";
import { planUpdateBody } from "@/lib/services/meetings/route-schemas";

/** Changes, stops or resumes a repeating meeting (meetings.manage). */
export async function PATCH(request: Request, { params }: { params: Promise<{ planId: string }> }) {
  try {
    const staff = await requireAnyPermission(["meetings.manage"]);
    const planId = uuid.parse((await params).planId);
    const data = planUpdateBody.parse(await request.json());
    const plan = await updatePlan({ societyId: staff.societyId, actor: staff, planId, data });
    return Response.json({ success: true, plan });
  } catch (error) {
    return accountingErrorResponse(error, "PATCH /api/admin/meetings/plans/[id]");
  }
}
