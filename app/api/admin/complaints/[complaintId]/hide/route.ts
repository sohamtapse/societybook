import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { requireAnyPermission } from "@/lib/services/bank/route-helpers";
import { hideComplaintFromResidents } from "@/lib/services/complaints/complaints";

/** Makes a complaint raised for everyone visible to staff and its own flat only (complaints.assign). */
export async function POST(_request: Request, { params }: { params: Promise<{ complaintId: string }> }) {
  try {
    const staff = await requireAnyPermission(["complaints.assign"]);
    const complaintId = uuid.parse((await params).complaintId);
    const complaint = await hideComplaintFromResidents({ societyId: staff.societyId, actor: staff, complaintId });
    return Response.json({ success: true, complaint });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/complaints/[id]/hide");
  }
}
