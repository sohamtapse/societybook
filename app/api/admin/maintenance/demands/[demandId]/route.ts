import { NextRequest } from "next/server";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { getDemandDetail } from "@/lib/services/collections/billing";

export async function GET(_request: NextRequest, { params }: { params: Promise<{ demandId: string }> }) {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.view_all");
    const demandId = uuid.parse((await params).demandId);
    return Response.json(await getDemandDetail(staff.societyId, demandId));
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/maintenance/demands/[demandId]");
  }
}
