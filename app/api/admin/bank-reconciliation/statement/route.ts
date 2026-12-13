import { NextRequest } from "next/server";
import { z } from "zod";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { isoDate, uuid } from "@/lib/accounting/route-schemas";
import { AuthorizationError } from "@/lib/auth/context";
import { computeReconciliation } from "@/lib/services/bank/reconcile";
import { BANK_VIEW, formatParam, moneyString, requireAnyPermission, staffName } from "@/lib/services/bank/route-helpers";
import { societyIdentity } from "@/lib/services/reports/common";
import { reconciliationDoc } from "@/lib/services/reports/documents";
import { renderReport } from "@/lib/services/reports/export";

const params = z.object({ accountId: uuid, asOf: isoDate, statementBalance: moneyString.optional(), format: formatParam });

/** Draft bank reconciliation statement as of a date (?format=csv|xlsx|pdf to export). */
export async function GET(request: NextRequest) {
  try {
    const staff = await requireAnyPermission(BANK_VIEW);
    const sp = Object.fromEntries(new URL(request.url).searchParams);
    const p = params.parse({ ...sp, format: sp.format || undefined, statementBalance: sp.statementBalance || undefined });
    const data = await computeReconciliation({ societyId: staff.societyId, accountId: p.accountId, asOf: p.asOf, statementBalance: p.statementBalance });
    if (p.format === "json") return Response.json({ statement: data });
    if (!staff.isSystemAdmin && !staff.permissions?.has("reports.export")) {
      throw new AuthorizationError("Missing required permission: reports.export");
    }
    const [society, generatedBy] = await Promise.all([societyIdentity(staff.societyId), staffName(staff.id)]);
    return await renderReport({ ...reconciliationDoc(data), society, generatedAt: new Date(), generatedBy }, p.format);
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/bank-reconciliation/statement");
  }
}
