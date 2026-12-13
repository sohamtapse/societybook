import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { requireAnyPermission } from "@/lib/services/bank/route-helpers";
import { AUDIT_ANY } from "@/lib/services/audit/audits";
import { removeAuditDocument, serveAuditDocument } from "@/lib/services/audit/documents";

type Ctx = { params: Promise<{ documentId: string }> };

export async function GET(_request: Request, { params }: Ctx) {
  try {
    const staff = await requireAnyPermission(AUDIT_ANY);
    const documentId = uuid.parse((await params).documentId);
    return await serveAuditDocument(staff.societyId, documentId);
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/audit/documents/[id]");
  }
}

/** The uploader or an audit manager, while the audit is not closed. */
export async function DELETE(_request: Request, { params }: Ctx) {
  try {
    const staff = await requireAnyPermission(AUDIT_ANY);
    const documentId = uuid.parse((await params).documentId);
    await removeAuditDocument({ societyId: staff.societyId, actor: staff, attachmentId: documentId });
    return Response.json({ success: true });
  } catch (error) {
    return accountingErrorResponse(error, "DELETE /api/admin/audit/documents/[id]");
  }
}
