import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { requireAnyPermission } from "@/lib/services/bank/route-helpers";
import { changeComplaintStatus } from "@/lib/services/complaints/complaints";
import { statusBody } from "@/lib/services/complaints/route-schemas";

/** Status action: start, hold, resume, resolve, close or reopen (complaints.resolve). hold, resolve and reopen need a note. */
export async function POST(request: Request, { params }: { params: Promise<{ complaintId: string }> }) {
  try {
    const staff = await requireAnyPermission(["complaints.resolve"]);
    const complaintId = uuid.parse((await params).complaintId);
    const body = statusBody.parse(await request.json());
    const complaint = await changeComplaintStatus({ societyId: staff.societyId, actor: staff, complaintId, ...body });
    return Response.json({ success: true, complaint });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/complaints/[id]/status");
  }
}
