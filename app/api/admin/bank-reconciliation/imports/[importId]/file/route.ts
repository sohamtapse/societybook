import { NextRequest } from "next/server";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { serveStatementFile } from "@/lib/services/bank/imports";
import { BANK_VIEW, requireAnyPermission } from "@/lib/services/bank/route-helpers";

/** Downloads the original statement file exactly as uploaded. */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ importId: string }> }) {
  try {
    const staff = await requireAnyPermission(BANK_VIEW);
    const importId = uuid.parse((await params).importId);
    return await serveStatementFile(staff.societyId, importId);
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/bank-reconciliation/imports/[importId]/file");
  }
}
