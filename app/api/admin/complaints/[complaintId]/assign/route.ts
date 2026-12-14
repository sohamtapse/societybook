import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { requireAnyPermission } from "@/lib/services/bank/route-helpers";
import { assignComplaint } from "@/lib/services/complaints/complaints";
import { assignBody } from "@/lib/services/complaints/route-schemas";

/** Assigns, reassigns or unassigns (assignedToUserId: null) the complaint (complaints.assign). */
export async function POST(request: Request, { params }: { params: Promise<{ complaintId: string }> }) {
  try {
    const staff = await requireAnyPermission(["complaints.assign"]);
    const complaintId = uuid.parse((await params).complaintId);
    const body = assignBody.parse(await request.json());
    const complaint = await assignComplaint({ societyId: staff.societyId, actor: staff, complaintId, ...body });
    return Response.json({ success: true, complaint });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/complaints/[id]/assign");
  }
}
