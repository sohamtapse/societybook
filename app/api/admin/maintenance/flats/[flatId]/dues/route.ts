import { NextRequest } from "next/server";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { flatDuesBreakdown } from "@/lib/services/collections/reports";

/** One flat's open dues (opening balance + each unpaid bill) and ledger position. */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ flatId: string }> }) {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.view_all");
    const flatId = uuid.parse((await params).flatId);
    return Response.json(await flatDuesBreakdown(staff.societyId, flatId));
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/maintenance/flats/[flatId]/dues");
  }
}
