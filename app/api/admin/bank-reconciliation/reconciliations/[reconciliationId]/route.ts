import { NextRequest } from "next/server";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { AuthorizationError } from "@/lib/auth/context";
import { getReconciliation } from "@/lib/services/bank/reconcile";
import { BANK_VIEW, formatParam, requireAnyPermission, staffName } from "@/lib/services/bank/route-helpers";
import { societyIdentity } from "@/lib/services/reports/common";
import { reconciliationDoc } from "@/lib/services/reports/documents";
import { renderReport } from "@/lib/services/reports/export";

/** An approved (or reopened) reconciliation with its snapshot; ?format=csv|xlsx|pdf exports it. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ reconciliationId: string }> }) {
  try {
    const staff = await requireAnyPermission(BANK_VIEW);
    const id = uuid.parse((await params).reconciliationId);
    const format = formatParam.parse(new URL(request.url).searchParams.get("format") || undefined);
    const rec = await getReconciliation(staff.societyId, id);
    if (format === "json") return Response.json({ reconciliation: rec });
    if (!staff.isSystemAdmin && !staff.permissions?.has("reports.export")) {
      throw new AuthorizationError("Missing required permission: reports.export");
    }
    const [society, generatedBy] = await Promise.all([societyIdentity(staff.societyId), staffName(staff.id)]);
    const doc = reconciliationDoc(rec.report, { approvedBy: rec.approvedBy, approvedAt: rec.approvedAt, status: rec.status });
    return await renderReport({ ...doc, society, generatedAt: new Date(), generatedBy }, format);
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/bank-reconciliation/reconciliations/[reconciliationId]");
  }
}
