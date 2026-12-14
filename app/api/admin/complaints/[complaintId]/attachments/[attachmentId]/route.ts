import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { requireAnyPermission } from "@/lib/services/bank/route-helpers";
import { COMPLAINT_ANY, COMPLAINT_WRITE, complaintForFiles, removeComplaintAttachment } from "@/lib/services/complaints/complaints";
import { serveAttachment } from "@/lib/services/documents/attachments";

type Ctx = { params: Promise<{ complaintId: string; attachmentId: string }> };

/** Downloads a complaint file. */
export async function GET(_request: Request, { params }: Ctx) {
  try {
    const staff = await requireAnyPermission(COMPLAINT_ANY);
    const p = await params;
    const complaintId = uuid.parse(p.complaintId);
    const attachmentId = uuid.parse(p.attachmentId);
    const c = await complaintForFiles(staff.societyId, complaintId, false);
    return await serveAttachment(staff.societyId, "complaint", c.id, attachmentId);
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/complaints/[id]/attachments/[id]");
  }
}

/** Removes a file: its uploader or complaints.assign, while the complaint is not closed. */
export async function DELETE(_request: Request, { params }: Ctx) {
  try {
    const staff = await requireAnyPermission(COMPLAINT_WRITE);
    const p = await params;
    const complaintId = uuid.parse(p.complaintId);
    const attachmentId = uuid.parse(p.attachmentId);
    await removeComplaintAttachment({ societyId: staff.societyId, actor: staff, complaintId, attachmentId });
    return Response.json({ success: true });
  } catch (error) {
    return accountingErrorResponse(error, "DELETE /api/admin/complaints/[id]/attachments/[id]");
  }
}
