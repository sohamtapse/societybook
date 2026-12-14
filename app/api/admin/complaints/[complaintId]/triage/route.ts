import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { requireAnyPermission } from "@/lib/services/bank/route-helpers";
import { triageComplaint } from "@/lib/services/complaints/complaints";
import { triageBody } from "@/lib/services/complaints/route-schemas";

/** Changes priority and/or due date (complaints.assign). */
export async function POST(request: Request, { params }: { params: Promise<{ complaintId: string }> }) {
  try {
    const staff = await requireAnyPermission(["complaints.assign"]);
    const complaintId = uuid.parse((await params).complaintId);
    const body = triageBody.parse(await request.json());
    const complaint = await triageComplaint({ societyId: staff.societyId, actor: staff, complaintId, ...body });
    return Response.json({ success: true, complaint });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/complaints/[id]/triage");
  }
}
