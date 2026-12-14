import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { requireAnyPermission } from "@/lib/services/bank/route-helpers";
import { addComment, COMPLAINT_WRITE } from "@/lib/services/complaints/complaints";
import { commentBody } from "@/lib/services/complaints/route-schemas";

/** Adds a comment (any complaint write permission). isInternal comments are never shown to residents. */
export async function POST(request: Request, { params }: { params: Promise<{ complaintId: string }> }) {
  try {
    const staff = await requireAnyPermission(COMPLAINT_WRITE);
    const complaintId = uuid.parse((await params).complaintId);
    const body = commentBody.parse(await request.json());
    const comment = await addComment({ societyId: staff.societyId, actor: staff, complaintId, ...body });
    return Response.json({ success: true, comment }, { status: 201 });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/complaints/[id]/comments");
  }
}
