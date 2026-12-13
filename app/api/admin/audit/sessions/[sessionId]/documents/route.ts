import { z } from "zod";
import { AccountingError, accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { requireAnyPermission } from "@/lib/services/bank/route-helpers";
import { AUDIT_ANY } from "@/lib/services/audit/audits";
import { addAuditDocument } from "@/lib/services/audit/documents";

const fields = z.object({ category: z.string().max(32), observationId: uuid.optional() });

/**
 * Upload an audit document (multipart: file, category, optional observationId).
 * Audit documents: audit.manage or the auditor. Rectification evidence on an observation: audit.rectify.
 */
export async function POST(request: Request, { params }: { params: Promise<{ sessionId: string }> }) {
  try {
    const staff = await requireAnyPermission(AUDIT_ANY);
    const sessionId = uuid.parse((await params).sessionId);
    const form = await request.formData().catch(() => {
      throw new AccountingError("Send the file as multipart/form-data", "INVALID_FILE", 400);
    });
    const file = form.get("file");
    if (!(file instanceof File)) throw new AccountingError("file is required", "INVALID_FILE", 400);
    const { category, observationId } = fields.parse({
      category: form.get("category") ?? "",
      observationId: form.get("observationId") || undefined,
    });
    const document = await addAuditDocument({ societyId: staff.societyId, actor: staff, sessionId, observationId, category, file });
    return Response.json({ success: true, document }, { status: 201 });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/audit/sessions/[id]/documents");
  }
}
