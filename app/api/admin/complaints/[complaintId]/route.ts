import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { requireAnyPermission } from "@/lib/services/bank/route-helpers";
import { COMPLAINT_ANY, getComplaintDetail, updateComplaint } from "@/lib/services/complaints/complaints";
import { complaintUpdateBody } from "@/lib/services/complaints/route-schemas";

type Ctx = { params: Promise<{ complaintId: string }> };

/** A complaint with comments, history and files. */
export async function GET(_request: Request, { params }: Ctx) {
  try {
    const staff = await requireAnyPermission(COMPLAINT_ANY);
    const complaintId = uuid.parse((await params).complaintId);
    return Response.json({ success: true, ...(await getComplaintDetail(staff.societyId, complaintId, staff)) });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/complaints/[id]");
  }
}

/** Edits the complaint's details (complaints.create). Not allowed once closed. */
export async function PATCH(request: Request, { params }: Ctx) {
  try {
    const staff = await requireAnyPermission(["complaints.create"]);
    const complaintId = uuid.parse((await params).complaintId);
    const data = complaintUpdateBody.parse(await request.json());
    const complaint = await updateComplaint({ societyId: staff.societyId, actor: staff, complaintId, data });
    return Response.json({ success: true, complaint });
  } catch (error) {
    return accountingErrorResponse(error, "PATCH /api/admin/complaints/[id]");
  }
}
