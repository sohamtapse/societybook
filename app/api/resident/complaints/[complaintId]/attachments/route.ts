import { requireResident } from "@/lib/auth/context";
import { AccountingError, accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { addFlatComplaintAttachment } from "@/lib/services/complaints/complaints";

/** Adds a photo or PDF (multipart field "file") to a complaint of the signed-in flat; compressed before storing. */
export async function POST(request: Request, { params }: { params: Promise<{ complaintId: string }> }) {
  try {
    const resident = await requireResident();
    const complaintId = uuid.parse((await params).complaintId);
    const form = await request.formData().catch(() => {
      throw new AccountingError("Send the file as multipart/form-data", "INVALID_FILE", 400);
    });
    const file = form.get("file");
    if (!(file instanceof File)) throw new AccountingError("file is required", "INVALID_FILE", 400);
    const attachment = await addFlatComplaintAttachment({
      societyId: resident.societyId,
      flatId: resident.flatId,
      portalAccountId: resident.id,
      complaintId,
      file,
    });
    return Response.json({ success: true, attachment }, { status: 201 });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/resident/complaints/[id]/attachments");
  }
}
