import { requireResident } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { serveFlatComplaintAttachment } from "@/lib/services/complaints/complaints";

/** A file a resident attached to a complaint the signed-in flat can read. */
export async function GET(_request: Request, { params }: { params: Promise<{ complaintId: string; attachmentId: string }> }) {
  try {
    const resident = await requireResident();
    const p = await params;
    return await serveFlatComplaintAttachment(resident.societyId, resident.flatId, uuid.parse(p.complaintId), uuid.parse(p.attachmentId));
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/resident/complaints/[id]/attachments/[id]");
  }
}
