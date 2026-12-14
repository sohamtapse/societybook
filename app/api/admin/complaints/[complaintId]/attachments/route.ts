import { AccountingError, accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { requireAnyPermission } from "@/lib/services/bank/route-helpers";
import { addComplaintAttachment, COMPLAINT_WRITE } from "@/lib/services/complaints/complaints";

/** Attaches a PDF or photo (multipart field "file"; any complaint write permission; at most 10 per complaint). */
export async function POST(request: Request, { params }: { params: Promise<{ complaintId: string }> }) {
  try {
    const staff = await requireAnyPermission(COMPLAINT_WRITE);
    const complaintId = uuid.parse((await params).complaintId);
    const form = await request.formData().catch(() => {
      throw new AccountingError("Send the file as multipart/form-data", "INVALID_FILE", 400);
    });
    const file = form.get("file");
    if (!(file instanceof File)) throw new AccountingError("file is required", "INVALID_FILE", 400);
    const attachment = await addComplaintAttachment({ societyId: staff.societyId, actor: staff, complaintId, file });
    return Response.json({ success: true, attachment }, { status: 201 });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/complaints/[id]/attachments");
  }
}
